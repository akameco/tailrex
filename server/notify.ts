import { $ } from "bun";
import { chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";
import * as webpush from "web-push";
import { RexControl } from "../web/src/rex";
import { Store, pickStatus, type ProgramStatus } from "../web/src/store";

export type Lang = "ja" | "en";
export type NewSubscription = webpush.PushSubscription & { lang?: unknown };
type StoredSubscription = webpush.PushSubscription & { lang?: Lang };

export type AnswerResult = { ok: true } | { ok: false; reason: "unknown" | "changed" | "failed" };

export type Notifier = {
  publicKey: string;
  subscribe(subscription: NewSubscription): Promise<void>;
  unsubscribe(endpoint: string): Promise<void>;
  test(endpoint: string): Promise<void>;
  answerPrompt(token: string, action: string): Promise<AnswerResult>;
};

export type NotifyReason = "blocked" | "done";

type PromptAnswer = { action: "allow" | "deny"; keys: string };

const CLAUDE_CODE_ALLOW_KEY = "1";
const ESCAPE_KEY = "\x1b";
const CLAUDE_CODE_PERMISSION_ANSWERS: readonly PromptAnswer[] = [
  { action: "allow", keys: CLAUDE_CODE_ALLOW_KEY },
  { action: "deny", keys: ESCAPE_KEY },
];

const REPORT_DELAY_MS = 2_000;
const BASELINE_LOAD_MS = 5_000;
const PROMPT_TOKEN_LIFETIME_MS = 30 * 60_000;
const PUSH_TTL_SECONDS = 600;
const SUBSCRIPTION_GONE_STATUSES = new Set([404, 410]);
const VAPID_SUBJECT = "mailto:rex-web@localhost";
const OWNER_READ_WRITE = 0o600;
const NANOSECONDS_PER_SECOND = 1e9;

const MESSAGES = {
  ja: {
    kind: { permission: "許可待ち", question: "質問への回答待ち", auth: "認証待ち" } as Record<string, string>,
    waiting: "入力待ち",
    done: "完了",
    program: "プログラム",
    allow: "許可",
    deny: "拒否",
    test: "通知のテストです",
  },
  en: {
    kind: { permission: "Needs permission", question: "Has a question", auth: "Needs sign-in" } as Record<string, string>,
    waiting: "Waiting for input",
    done: "Done",
    program: "A program",
    allow: "Allow",
    deny: "Deny",
    test: "Test notification",
  },
} satisfies Record<Lang, unknown>;

export const langOf = (value: unknown): Lang => (value === "en" ? "en" : "ja");

const isClaudeCodePermissionPrompt = (status: ProgramStatus) =>
  status.status === "blocked" && status.kind === "permission" && status.app === "claude-code";

export const answersFor = (status: ProgramStatus): readonly PromptAnswer[] =>
  isClaudeCodePermissionPrompt(status) ? CLAUDE_CODE_PERMISSION_ANSWERS : [];

export function reasonToNotify(previous: ProgramStatus | undefined, next: ProgramStatus | undefined): NotifyReason | null {
  const startedBlocking = next?.status === "blocked" && previous?.status !== "blocked";
  const finishedWork = next?.status === "done" && previous?.status === "working";
  if (startedBlocking) return "blocked";
  if (finishedWork) return "done";
  return null;
}

export function parseHidIdleSeconds(ioregOutput: string): number | null {
  const nanoseconds = ioregOutput.match(/"HIDIdleTime" = (\d+)/)?.[1];
  return nanoseconds ? Number(nanoseconds) / NANOSECONDS_PER_SECOND : null;
}

export async function macIdleSeconds(): Promise<number | null> {
  try {
    return parseHidIdleSeconds(await $`/usr/sbin/ioreg -c IOHIDSystem -d 4 -r -k HIDIdleTime`.quiet().nothrow().text());
  } catch {
    return null;
  }
}

export type PromptNotice = {
  reason: NotifyReason;
  status: ProgramStatus;
  sessionLabel: string;
  sessionId: string;
  windowId: string;
  blockId: string;
  blockTitle?: string;
  token?: string;
  answers: readonly PromptAnswer[];
};

export function promptNotification(lang: Lang, notice: PromptNotice) {
  const text = MESSAGES[lang];
  const { status } = notice;
  const program = status.app || notice.blockTitle || text.program;
  const state = notice.reason === "blocked" ? (text.kind[status.kind ?? ""] ?? text.waiting) : text.done;
  return {
    title: `${notice.sessionLabel}: ${state}`,
    body: status.msg ? `${program} — ${status.msg}` : program,
    tag: notice.blockId,
    sessionId: notice.sessionId,
    windowId: notice.windowId,
    blockId: notice.blockId,
    token: notice.token,
    actions: notice.answers.map(({ action }) => ({ action, title: text[action] })),
  };
}

type OfferedPrompt = { sessionId: string; blockId: string; updatedAt?: string; answers: readonly PromptAnswer[] };
type PendingPrompt = OfferedPrompt & { expiresAt: number };

export class PendingPrompts {
  #byToken = new Map<string, PendingPrompt>();

  constructor(private readonly now: () => number = Date.now) {}

  offer(prompt: OfferedPrompt): string {
    const token = crypto.randomUUID();
    this.#byToken.set(token, { ...prompt, expiresAt: this.now() + PROMPT_TOKEN_LIFETIME_MS });
    return token;
  }

  claim(token: string, action: string) {
    this.#forgetExpired();
    const prompt = this.#byToken.get(token);
    const answer = prompt?.answers.find((candidate) => candidate.action === action);
    if (!prompt || !answer) return null;
    this.#byToken.delete(token);
    let settled = false;
    return {
      prompt,
      answer,
      settle: () => void (settled = true),
      [Symbol.dispose]: () => {
        if (!settled) this.#byToken.set(token, prompt);
      },
    };
  }

  #forgetExpired() {
    const now = this.now();
    this.#byToken
      .entries()
      .filter(([, prompt]) => prompt.expiresAt < now)
      .forEach(([token]) => this.#byToken.delete(token));
  }
}

class SubscriptionFile {
  #byEndpoint: Map<string, StoredSubscription>;

  private constructor(
    readonly path: string,
    subscriptions: StoredSubscription[],
  ) {
    this.#byEndpoint = new Map(subscriptions.map((subscription) => [subscription.endpoint, subscription]));
  }

  static async open(path: string) {
    const file = Bun.file(path);
    return new SubscriptionFile(path, (await file.exists()) ? await file.json() : []);
  }

  get size() {
    return this.#byEndpoint.size;
  }

  select(endpoint?: string): StoredSubscription[] {
    if (endpoint === undefined) return [...this.#byEndpoint.values()];
    const subscription = this.#byEndpoint.get(endpoint);
    return subscription ? [subscription] : [];
  }

  async put(subscription: StoredSubscription) {
    this.#byEndpoint.delete(subscription.endpoint);
    this.#byEndpoint.set(subscription.endpoint, subscription);
    await this.#save();
  }

  async remove(endpoint: string) {
    this.#byEndpoint.delete(endpoint);
    await this.#save();
  }

  async #save() {
    await writeOwnerOnly(this.path, JSON.stringify([...this.#byEndpoint.values()], null, 2));
  }
}

class DelayedReports {
  #timers = new Map<string, ReturnType<typeof setTimeout>>();

  schedule(blockId: string, report: () => void) {
    this.cancel(blockId);
    this.#timers.set(
      blockId,
      setTimeout(() => {
        this.#timers.delete(blockId);
        report();
      }, REPORT_DELAY_MS),
    );
  }

  cancel(blockId: string) {
    clearTimeout(this.#timers.get(blockId));
    this.#timers.delete(blockId);
  }
}

async function writeOwnerOnly(path: string, content: string) {
  await Bun.write(path, content);
  await chmod(path, OWNER_READ_WRITE);
}

type VapidKeys = { publicKey: string; privateKey: string };

async function loadOrCreateVapidKeys(stateDir: string): Promise<VapidKeys> {
  const { REX_WEB_VAPID_PUBLIC_KEY: publicKey, REX_WEB_VAPID_PRIVATE_KEY: privateKey } = process.env;
  if (publicKey && privateKey) return { publicKey, privateKey };
  const path = join(stateDir, "vapid.json");
  const saved = Bun.file(path);
  if (await saved.exists()) return saved.json();
  const keys = webpush.generateVAPIDKeys();
  await writeOwnerOnly(path, JSON.stringify(keys));
  return keys;
}

export async function startNotifier(options: {
  stateDir: string;
  controlUrl: string;
  makeSocket?: (url: string, protocol: string) => WebSocket;
  onPayload?: (payload: object) => void;
}): Promise<Notifier> {
  await mkdir(options.stateDir, { recursive: true });
  const vapid = await loadOrCreateVapidKeys(options.stateDir);
  webpush.setVapidDetails(VAPID_SUBJECT, vapid.publicKey, vapid.privateKey);

  const subscriptions = await SubscriptionFile.open(join(options.stateDir, "push-subscriptions.json"));
  const macInUseWithinSeconds = Number(process.env.REX_WEB_PUSH_MAC_IDLE_SECS ?? 60);
  const rex = new RexControl(options.controlUrl, { name: "rex-web notifier", version: "0.1.0", platform: "macos" }, options.makeSocket);
  const store = new Store(rex);
  const prompts = new PendingPrompts();
  const delayedReports = new DelayedReports();

  async function pushTo(subscription: StoredSubscription, payload: object) {
    const { lang: _, ...target } = subscription;
    try {
      await webpush.sendNotification(target, JSON.stringify(payload), { TTL: PUSH_TTL_SECONDS, urgency: "high" });
    } catch (error) {
      const { statusCode, body } = error as Partial<webpush.WebPushError>;
      if (statusCode !== undefined && SUBSCRIPTION_GONE_STATUSES.has(statusCode)) await subscriptions.remove(subscription.endpoint);
      else console.error(`push failed: ${statusCode ?? ""} ${body ?? error}`);
    }
  }

  async function send(compose: (lang: Lang) => object, onlyEndpoint?: string) {
    options.onPayload?.(compose("ja"));
    await Promise.all(subscriptions.select(onlyEndpoint).map((subscription) => pushTo(subscription, compose(langOf(subscription.lang)))));
  }

  async function isMacInUse() {
    const idle = await macIdleSeconds();
    return idle !== null && idle < macInUseWithinSeconds;
  }

  async function report(blockId: string, reason: NotifyReason) {
    const status = store.status.get(blockId);
    if (status?.status !== reason || subscriptions.size === 0) return;
    const location = store.findBlock(blockId);
    if (!location) return;
    const { session, window } = location;
    if (await isMacInUse()) {
      console.log(`push skipped (Mac in use): ${session.label} ${reason}`);
      return;
    }
    console.log(`push: ${session.label} ${reason}`);
    const answers = answersFor(status);
    const token = answers.length > 0 ? prompts.offer({ sessionId: session.session_id, blockId, updatedAt: status.updatedAt, answers }) : undefined;
    const notice: PromptNotice = {
      reason,
      status,
      sessionLabel: session.label,
      sessionId: session.session_id,
      windowId: window.window_id,
      blockId,
      blockTitle: store.titles.get(blockId),
      token,
      answers,
    };
    await send((lang) => promptNotification(lang, notice));
  }

  let previous = new Map<string, ProgramStatus>();
  let baselineUntil = 0;

  store.subscribe(() => {
    const current = store.status;
    const loadingBaseline = Date.now() < baselineUntil;
    for (const blockId of new Set(previous.keys()).union(new Set(current.keys()))) {
      const reason = loadingBaseline ? null : reasonToNotify(previous.get(blockId), current.get(blockId));
      const backToWork = current.get(blockId)?.status === "working";
      if (reason) delayedReports.schedule(blockId, () => void report(blockId, reason));
      else if (backToWork) delayedReports.cancel(blockId);
    }
    previous = new Map(current);
  });

  const blockMethod = (prompt: OfferedPrompt, method: string, args: object) =>
    rex.call("block.method", { session_id: prompt.sessionId, block_id: prompt.blockId, method, args });

  async function answerPrompt(token: string, action: string): Promise<AnswerResult> {
    using claim = prompts.claim(token, action);
    if (!claim) return { ok: false, reason: "unknown" };
    try {
      const current = pickStatus((await blockMethod(claim.prompt, "program_status", {})).records ?? []);
      const stillAsking = current?.status === "blocked" && current.updatedAt === claim.prompt.updatedAt;
      if (!stillAsking) {
        claim.settle();
        return { ok: false, reason: "changed" };
      }
      await blockMethod(claim.prompt, "write", { data: claim.answer.keys });
      claim.settle();
      console.log(`answered from a notification: ${action}`);
      return { ok: true };
    } catch (error) {
      console.error(`act failed: ${error}`);
      return { ok: false, reason: "failed" };
    }
  }

  rex.onState((state) => {
    if (state !== "open") return;
    baselineUntil = Date.now() + BASELINE_LOAD_MS;
    store.load().catch((error) => console.error(`notifier: load failed: ${error}`));
  });
  rex.connect().catch((error) => console.error(`notifier: ${error}`));

  return {
    publicKey: vapid.publicKey,
    subscribe: ({ endpoint, keys, lang }) =>
      subscriptions.put({ endpoint, keys: { p256dh: String(keys?.p256dh ?? ""), auth: String(keys?.auth ?? "") }, lang: langOf(lang) }),
    unsubscribe: (endpoint) => subscriptions.remove(endpoint),
    test: (endpoint) => send((lang) => ({ title: "rex-web", body: MESSAGES[lang].test, tag: "rex-web-test" }), endpoint),
    answerPrompt,
  };
}
