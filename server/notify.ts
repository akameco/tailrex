import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  findActivePortTarget,
  type ActivePortTarget,
} from "../web/src/core/ports";
import { isRemoteBlock } from "../web/src/core/rex-capabilities";
import { readNewestText } from "../web/src/core/tail";
import { RexControl, type BlockMethodResult } from "../web/src/rex";
import { Store, pickStatus, type ProgramStatus } from "../web/src/store";
import { OWNER_ONLY_DIR, writeOwnerOnlyFile } from "./fs-utils";
import {
  GENERIC_BLOCK_LABELS,
  cleanNotificationTitle,
  displayProgramName,
  extractTerminalSnippet,
  formatNotificationPlace,
  normalizeSnippet,
} from "./notify-content";
import {
  generateVapidKeys,
  sendPush,
  type PushSubscription,
  type VapidKeys,
} from "./webpush";

export type Lang = "ja" | "en";
export type NewSubscription = PushSubscription & { lang?: unknown };
type StoredSubscription = PushSubscription & { lang?: Lang };

export type AnswerResult =
  { ok: true } | { ok: false; reason: "unknown" | "changed" | "failed" };

export type Notifier = {
  readonly connected: boolean;
  publicKey: string;
  subscribe(subscription: NewSubscription): Promise<void>;
  unsubscribe(endpoint: string): Promise<void>;
  test(endpoint: string): Promise<void>;
  answerPrompt(token: string, action: string): Promise<AnswerResult>;
  findListeningPort(
    port: number,
    preferredBlockId?: string,
    excludedPorts?: ReadonlySet<number>,
  ): ActivePortTarget | null;
  refreshPorts(sessionId?: string): Promise<void>;
  close(): void;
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
const MAX_PENDING_PROMPTS = 256;
const DEFAULT_MAC_IDLE_SECS = 60;
const PUSH_TTL_SECONDS = 600;
const SUBSCRIPTION_GONE_STATUSES = new Set([404, 410]);
const VAPID_SUBJECT = "mailto:tailrex@localhost";
const NANOSECONDS_PER_SECOND = 1e9;
const IOREG_TIMEOUT_MS = 2_000;
const MAC_IDLE_CACHE_TTL_MS = 1_500;

const MESSAGES = {
  ja: {
    kind: {
      permission: "許可待ち",
      question: "質問への回答待ち",
      auth: "認証待ち",
    } as Record<string, string>,
    waiting: "入力待ち",
    done: "完了",
    program: "プログラム",
    allow: "許可",
    deny: "拒否",
    test: "通知のテストです",
  },
  en: {
    kind: {
      permission: "Needs permission",
      question: "Has a question",
      auth: "Needs sign-in",
    } as Record<string, string>,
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
  status.status === "blocked" &&
  status.kind === "permission" &&
  status.app === "claude-code";

export const answersFor = (status: ProgramStatus): readonly PromptAnswer[] =>
  isClaudeCodePermissionPrompt(status) ? CLAUDE_CODE_PERMISSION_ANSWERS : [];

export function reasonToNotify(
  previous: ProgramStatus | undefined,
  next: ProgramStatus | undefined,
): NotifyReason | null {
  const startedBlocking =
    next?.status === "blocked" && previous?.status !== "blocked";
  const finishedWork =
    next?.status === "done" && previous?.status === "working";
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
    const proc = Bun.spawn(
      [
        "/usr/sbin/ioreg",
        "-c",
        "IOHIDSystem",
        "-d",
        "4",
        "-r",
        "-k",
        "HIDIdleTime",
      ],
      {
        stdout: "pipe",
        stderr: "ignore",
      },
    );
    const timer = setTimeout(() => proc.kill(), IOREG_TIMEOUT_MS);
    try {
      const [exitCode, text] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
      ]);
      return exitCode === 0 ? parseHidIdleSeconds(text) : null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

const SNIPPET_READ_BYTES = 16_384;

export type PromptNotice = {
  reason: NotifyReason;
  status: ProgramStatus;
  sessionLabel: string;
  sessionId: string;
  windowId: string;
  windowLabel?: string;
  blockId: string;
  blockLabel?: string;
  blockTitle?: string;
  snippet?: string;
  token?: string;
  answers: readonly PromptAnswer[];
};

function pickTopic(
  notice: PromptNotice,
  program: string,
  usedBlockLabel: boolean,
): string | undefined {
  const blockLabelCandidate =
    !usedBlockLabel &&
    notice.blockLabel &&
    !GENERIC_BLOCK_LABELS.test(notice.blockLabel.trim())
      ? notice.blockLabel
      : undefined;
  const candidates = [
    cleanNotificationTitle(notice.status.title),
    cleanNotificationTitle(notice.blockTitle),
    cleanNotificationTitle(blockLabelCandidate),
  ];
  const duplicates = new Set(
    [program, notice.status.app, notice.sessionLabel, notice.windowLabel]
      .map((value) => value?.trim().toLowerCase())
      .filter((value): value is string => Boolean(value)),
  );
  return candidates.find(
    (candidate) => candidate && !duplicates.has(candidate.toLowerCase()),
  );
}

function formatNotificationBody(
  program: string,
  topic: string | undefined,
  detail: string | undefined,
): string {
  if (topic && detail) return `${topic} (${program})\n${detail}`;
  if (!topic && detail) return `${program} — ${detail}`;
  if (topic) return `${topic} (${program})`;
  return program;
}

export function promptNotification(lang: Lang, notice: PromptNotice) {
  const text = MESSAGES[lang];
  const { status } = notice;
  const { place, usedBlockLabel } = formatNotificationPlace(
    notice.sessionLabel,
    notice.windowLabel,
    notice.blockLabel,
  );
  const state =
    notice.reason === "blocked"
      ? (text.kind[status.kind ?? ""] ?? text.waiting)
      : text.done;
  const program =
    displayProgramName(status.app) ||
    cleanNotificationTitle(notice.blockTitle) ||
    text.program;
  const topic = pickTopic(notice, program, usedBlockLabel);
  const rawDetail =
    normalizeSnippet(status.msg) ?? normalizeSnippet(notice.snippet);
  const detail =
    rawDetail &&
    rawDetail !== topic &&
    rawDetail.toLowerCase() !== program.toLowerCase()
      ? rawDetail
      : undefined;

  return {
    title: `${place}: ${state}`,
    body: formatNotificationBody(program, topic, detail),
    tag: notice.blockId,
    sessionId: notice.sessionId,
    windowId: notice.windowId,
    blockId: notice.blockId,
    token: notice.token,
    actions: notice.answers.map(({ action }) => ({
      action,
      title: text[action],
    })),
  };
}

type OfferedPrompt = {
  sessionId: string;
  blockId: string;
  updatedAt?: string;
  kind?: string;
  msg?: string;
  answers: readonly PromptAnswer[];
};
type PendingPrompt = OfferedPrompt & { expiresAt: number };

export class PendingPrompts {
  #byToken = new Map<string, PendingPrompt>();

  constructor(private readonly now: () => number = Date.now) {}

  offer(prompt: OfferedPrompt): string {
    this.#forgetExpired();
    while (this.#byToken.size >= MAX_PENDING_PROMPTS) {
      const oldest = this.#byToken.keys().next().value;
      if (oldest === undefined) break;
      this.#byToken.delete(oldest);
    }
    const token = crypto.randomUUID();
    this.#byToken.set(token, {
      ...prompt,
      expiresAt: this.now() + PROMPT_TOKEN_LIFETIME_MS,
    });
    return token;
  }

  claim(token: string, action: string) {
    this.#forgetExpired();
    const prompt = this.#byToken.get(token);
    const answer = prompt?.answers.find(
      (candidate) => candidate.action === action,
    );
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
  #saveChain = Promise.resolve();

  private constructor(
    readonly path: string,
    subscriptions: StoredSubscription[],
  ) {
    this.#byEndpoint = new Map(
      subscriptions.map((subscription) => [
        subscription.endpoint,
        subscription,
      ]),
    );
  }

  static async open(path: string) {
    const file = Bun.file(path);
    if (!(await file.exists())) return new SubscriptionFile(path, []);
    try {
      const parsed: unknown = await file.json();
      if (Array.isArray(parsed)) return new SubscriptionFile(path, parsed);
      console.error(`invalid push subscriptions file ${path}: expected array`);
    } catch (error) {
      console.error(`failed to read push subscriptions ${path}: ${error}`);
    }
    return new SubscriptionFile(path, []);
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

  #save() {
    const snapshot = JSON.stringify([...this.#byEndpoint.values()], null, 2);
    const next = this.#saveChain.then(() =>
      writeOwnerOnlyFile(this.path, snapshot),
    );
    this.#saveChain = next.catch(() => {});
    return next;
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

  cancelAll() {
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }
}

function isVapidKeys(value: unknown): value is VapidKeys {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as VapidKeys).publicKey === "string" &&
    (value as VapidKeys).publicKey.length > 0 &&
    typeof (value as VapidKeys).privateKey === "string" &&
    (value as VapidKeys).privateKey.length > 0
  );
}

async function loadOrCreateVapidKeys(stateDir: string): Promise<VapidKeys> {
  const {
    TAILREX_VAPID_PUBLIC_KEY: publicKey,
    TAILREX_VAPID_PRIVATE_KEY: privateKey,
  } = process.env;
  if (publicKey && privateKey) return { publicKey, privateKey };
  const path = join(stateDir, "vapid.json");
  const saved = Bun.file(path);
  if (await saved.exists()) {
    const parsed: unknown = await saved.json().catch(() => null);
    if (isVapidKeys(parsed)) return parsed;
  }
  const keys = await generateVapidKeys();
  await writeOwnerOnlyFile(path, JSON.stringify(keys));
  return keys;
}

export async function startNotifier(options: {
  stateDir: string;
  controlUrl: string;
  makeSocket?: (url: string, protocol: string) => WebSocket;
  onPayload?: (payload: object) => void;
}): Promise<Notifier> {
  await mkdir(options.stateDir, { recursive: true, mode: OWNER_ONLY_DIR });
  const vapid = await loadOrCreateVapidKeys(options.stateDir);

  const subscriptions = await SubscriptionFile.open(
    join(options.stateDir, "push-subscriptions.json"),
  );
  const configuredIdleSecs = Number(
    process.env.TAILREX_PUSH_MAC_IDLE_SECS ?? DEFAULT_MAC_IDLE_SECS,
  );
  const macInUseWithinSeconds =
    Number.isFinite(configuredIdleSecs) && configuredIdleSecs >= 0
      ? configuredIdleSecs
      : DEFAULT_MAC_IDLE_SECS;
  const rex = new RexControl(
    options.controlUrl,
    { name: "tailrex notifier", version: "0.1.0", platform: "macos" },
    options.makeSocket,
  );
  const store = new Store(rex);
  const prompts = new PendingPrompts();
  const delayedReports = new DelayedReports();

  async function pushTo(subscription: StoredSubscription, payload: object) {
    const { lang: _, ...target } = subscription;
    try {
      const response = await sendPush(target, JSON.stringify(payload), {
        vapid,
        subject: VAPID_SUBJECT,
        ttl: PUSH_TTL_SECONDS,
        urgency: "high",
      });
      if (SUBSCRIPTION_GONE_STATUSES.has(response.status))
        await subscriptions.remove(subscription.endpoint);
      else if (!response.ok)
        console.error(
          `push failed: ${response.status} ${await response.text()}`,
        );
    } catch (error) {
      console.error(`push failed: ${error}`);
    }
  }

  async function send(compose: (lang: Lang) => object, onlyEndpoint?: string) {
    options.onPayload?.(compose("ja"));
    await Promise.all(
      subscriptions
        .select(onlyEndpoint)
        .map((subscription) =>
          pushTo(subscription, compose(langOf(subscription.lang))),
        ),
    );
  }

  let cachedIdle: { at: number; value: number | null } | null = null;
  let inflightIdle: Promise<number | null> | null = null;

  async function isMacInUse() {
    const now = Date.now();
    let idle: number | null;
    if (cachedIdle && now - cachedIdle.at < MAC_IDLE_CACHE_TTL_MS) {
      idle = cachedIdle.value;
    } else {
      inflightIdle ??= macIdleSeconds()
        .then((value) => {
          cachedIdle = { at: Date.now(), value };
          return value;
        })
        .finally(() => {
          inflightIdle = null;
        });
      idle = await inflightIdle;
    }
    return idle !== null && idle < macInUseWithinSeconds;
  }

  async function report(blockId: string, reason: NotifyReason) {
    const status = store.status.get(blockId);
    if (status?.status !== reason || subscriptions.size === 0) return;
    const location = store.findBlock(blockId);
    if (!location) return;
    const { session, window, block } = location;
    if (await isMacInUse()) {
      console.log(`push skipped (Mac in use): ${session.label} ${reason}`);
      return;
    }
    const callBlockMethod = (method: string, args: Record<string, unknown>) =>
      rex.call<BlockMethodResult>("block.method", {
        session_id: session.session_id,
        block_id: blockId,
        method,
        args,
      });
    const cachedTitle = store.titles.get(blockId);
    const [blockTitle, snippet] = await Promise.all([
      cachedTitle
        ? Promise.resolve(cachedTitle)
        : callBlockMethod("title", {})
            .then((result) =>
              typeof result.title === "string" ? result.title : undefined,
            )
            .catch(() => undefined),
      status.msg?.trim()
        ? Promise.resolve(undefined)
        : readNewestText(callBlockMethod, SNIPPET_READ_BYTES)
            .then(({ text }) => extractTerminalSnippet(text, reason))
            .catch(() => undefined),
    ]);
    if (store.status.get(blockId)?.status !== reason) return;
    console.log(`push: ${session.label} ${reason}`);
    const answers = answersFor(status);
    const token =
      answers.length > 0
        ? prompts.offer({
            sessionId: session.session_id,
            blockId,
            updatedAt: status.updatedAt,
            kind: status.kind,
            msg: status.msg,
            answers,
          })
        : undefined;
    const notice: PromptNotice = {
      reason,
      status,
      sessionLabel: session.label,
      sessionId: session.session_id,
      windowId: window.window_id,
      windowLabel: window.label,
      blockId,
      blockLabel: block.label,
      blockTitle,
      snippet,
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
    for (const [blockId, next] of current) {
      const reason = loadingBaseline
        ? null
        : reasonToNotify(previous.get(blockId), next);
      if (reason)
        delayedReports.schedule(blockId, () => void report(blockId, reason));
      else if (next.status === "working") delayedReports.cancel(blockId);
    }
    previous = new Map(current);
  });

  const blockMethod = <T>(
    prompt: OfferedPrompt,
    method: string,
    args: object,
  ) =>
    rex.call<T>("block.method", {
      session_id: prompt.sessionId,
      block_id: prompt.blockId,
      method,
      args,
    });

  async function answerPrompt(
    token: string,
    action: string,
  ): Promise<AnswerResult> {
    using claim = prompts.claim(token, action);
    if (!claim) return { ok: false, reason: "unknown" };
    try {
      const current = pickStatus(
        (
          await blockMethod<{ records?: Parameters<typeof pickStatus>[0] }>(
            claim.prompt,
            "program_status",
            {},
          )
        ).records ?? [],
      );
      const matchesPrompt =
        claim.prompt.updatedAt !== undefined
          ? current?.updatedAt === claim.prompt.updatedAt
          : current?.kind === claim.prompt.kind &&
            current?.msg === claim.prompt.msg;
      const stillAsking = current?.status === "blocked" && matchesPrompt;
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
    store
      .load()
      .catch((error) => console.error(`notifier: load failed: ${error}`));
  });
  rex.connect().catch((error) => console.error(`notifier: ${error}`));

  return {
    get connected() {
      return rex.state === "open";
    },
    publicKey: vapid.publicKey,
    subscribe: ({ endpoint, keys, lang }) =>
      subscriptions.put({
        endpoint,
        keys: {
          p256dh: String(keys?.p256dh ?? ""),
          auth: String(keys?.auth ?? ""),
        },
        lang: langOf(lang),
      }),
    unsubscribe: (endpoint) => subscriptions.remove(endpoint),
    test: (endpoint) =>
      send(
        (lang) => ({
          title: "tailrex",
          body: MESSAGES[lang].test,
          tag: "tailrex-test",
        }),
        endpoint,
      ),
    answerPrompt,
    findListeningPort: (port, preferredBlockId, excludedPorts) =>
      findActivePortTarget(store.ports, port, {
        preferredBlockId,
        excludedPorts,
        isRemote: (blockId) =>
          isRemoteBlock(store.findBlock(blockId)?.block, store.serverHostId),
      }),
    refreshPorts: (sessionId) => store.refreshPortsForSession(sessionId),
    close() {
      delayedReports.cancelAll();
      store.dispose();
      rex.close();
    },
  };
}
