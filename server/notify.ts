// Sends a Web Push notification to subscribed phones when a program in a
// Rex terminal, such as Claude Code, starts waiting for the user: it reports
// `blocked` (a permission prompt or a question), or goes from `working` to
// `done` (finished, waiting for the next prompt).
//
// The server holds its own control connection to Rex and follows program
// statuses with the same Store the app uses.

import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import * as webpush from "web-push";
type PushSubscription = webpush.PushSubscription;
import { RexControl } from "../web/src/rex";
import { Store, pickStatus, type ProgramStatus } from "../web/src/store";

export type ActResult = { ok: true } | { ok: false; reason: "unknown" | "changed" | "failed" };

export type Notifier = {
  publicKey: string;
  subscribe(sub: PushSubscription & { lang?: string }): Promise<void>;
  unsubscribe(endpoint: string): Promise<void>;
  test(endpoint: string): Promise<void>;
  // Answer a prompt from a notification's button.
  act(token: string, action: string): Promise<ActResult>;
};

// Buttons on a notification, for prompts we know how to answer. Claude
// Code's permission prompt takes "1" for yes and Esc for no.
type Answer = { action: "allow" | "deny"; keys: string };
export function answersFor(st: ProgramStatus): Answer[] {
  if (st.status === "blocked" && st.kind === "permission" && st.app === "claude-code") {
    return [
      { action: "allow", keys: "1" },
      { action: "deny", keys: "\x1b" },
    ];
  }
  return [];
}

type Vapid = { publicKey: string; privateKey: string };

// The VAPID key pair signs pushes. REX_WEB_VAPID_PUBLIC_KEY and
// REX_WEB_VAPID_PRIVATE_KEY take precedence; otherwise a pair is generated
// once and kept in the state folder, readable only by this user.
async function loadVapid(stateDir: string): Promise<Vapid> {
  const pub = process.env.REX_WEB_VAPID_PUBLIC_KEY;
  const priv = process.env.REX_WEB_VAPID_PRIVATE_KEY;
  if (pub && priv) return { publicKey: pub, privateKey: priv };
  const file = join(stateDir, "vapid.json");
  if (existsSync(file)) return (await Bun.file(file).json()) as Vapid;
  const keys = webpush.generateVAPIDKeys();
  await Bun.write(file, JSON.stringify(keys));
  chmodSync(file, 0o600);
  return keys;
}

// Seconds since the Mac last saw keyboard or mouse input, or null if unknown.
export async function macIdleSeconds(): Promise<number | null> {
  try {
    const p = Bun.spawn(["/usr/sbin/ioreg", "-c", "IOHIDSystem", "-d", "4", "-r", "-k", "HIDIdleTime"], { stdout: "pipe", stderr: "ignore" });
    const out = await new Response(p.stdout).text();
    const m = out.match(/"HIDIdleTime" = (\d+)/);
    return m ? Number(m[1]) / 1e9 : null;
  } catch {
    return null;
  }
}

export function trigger(prev: ProgramStatus | undefined, next: ProgramStatus | undefined): "blocked" | "done" | null {
  if (next?.status === "blocked" && prev?.status !== "blocked") return "blocked";
  if (next?.status === "done" && prev?.status === "working") return "done";
  return null;
}

// Notifications are written in the language of the phone that subscribed.
export type Lang = "ja" | "en";
const TEXT = {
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
};
const langOf = (x: unknown): Lang => (x === "en" ? "en" : "ja");

export async function startNotifier(opts: {
  stateDir: string;
  controlUrl: string;
  makeSocket?: (u: string, p: string) => WebSocket;
  // Sees every payload before it is encrypted. For tests.
  onSend?: (payload: any) => void;
}): Promise<Notifier> {
  mkdirSync(opts.stateDir, { recursive: true });
  const vapid = await loadVapid(opts.stateDir);
  webpush.setVapidDetails("mailto:rex-web@localhost", vapid.publicKey, vapid.privateKey);

  const subsFile = join(opts.stateDir, "push-subscriptions.json");
  let subs: PushSubscription[] = existsSync(subsFile) ? await Bun.file(subsFile).json() : [];
  const saveSubs = async () => {
    await Bun.write(subsFile, JSON.stringify(subs, null, 2));
    chmodSync(subsFile, 0o600);
  };

  // Don't buzz the phone while someone is using the Mac.
  const idleSecs = Number(process.env.REX_WEB_PUSH_MAC_IDLE_SECS ?? 60);
  const delayMs = 2000;

  async function send(make: (lang: Lang) => object, only?: string) {
    opts.onSend?.(make("ja"));
    const targets = only ? subs.filter((s) => s.endpoint === only) : subs;
    await Promise.all(
      targets.map(async (s) => {
        try {
          const { lang, ...sub } = s as typeof s & { lang?: string };
          await webpush.sendNotification(sub, JSON.stringify(make(langOf(lang))), { TTL: 600, urgency: "high" });
        } catch (err: any) {
          // 404/410: the subscription is gone (app uninstalled, permission revoked).
          if (err?.statusCode === 404 || err?.statusCode === 410) {
            subs = subs.filter((x) => x.endpoint !== s.endpoint);
            await saveSubs();
          } else {
            console.error(`push failed: ${err?.statusCode ?? ""} ${err?.body ?? err}`);
          }
        }
      }),
    );
  }

  const rex = new RexControl(opts.controlUrl, { name: "rex-web notifier", version: "0.1.0", platform: "macos" }, opts.makeSocket);
  const store = new Store(rex);
  let prev = new Map<string, ProgramStatus>();
  // Statuses read while (re)loading are the baseline, not changes.
  let warmUntil = 0;
  const pending = new Map<string, ReturnType<typeof setTimeout>>();

  store.subscribe(() => {
    const now = store.status;
    const warming = Date.now() < warmUntil;
    const ids = new Set([...prev.keys(), ...now.keys()]);
    for (const id of ids) {
      const why = warming ? null : trigger(prev.get(id), now.get(id));
      if (!why) {
        // Back to work before the delay ran out: nothing to report.
        if (now.get(id)?.status === "working") {
          clearTimeout(pending.get(id));
          pending.delete(id);
        }
        continue;
      }
      clearTimeout(pending.get(id));
      pending.set(
        id,
        setTimeout(() => {
          pending.delete(id);
          void report(id, why);
        }, delayMs),
      );
    }
    prev = new Map(now);
  });

  async function report(blockId: string, why: "blocked" | "done") {
    const st = store.status.get(blockId);
    if (st?.status !== why || subs.length === 0) return;
    const where = store.findBlock(blockId);
    if (!where) return;
    const idle = await macIdleSeconds();
    if (idle !== null && idle < idleSecs) {
      console.log(`push skipped (Mac in use): ${where.session.label} ${why}`);
      return;
    }
    console.log(`push: ${where.session.label} ${why}`);
    const answers = answersFor(st);
    let token: string | undefined;
    if (answers.length) {
      token = crypto.randomUUID();
      prompts.set(token, { sessionId: where.session.session_id, blockId, updatedAt: st.updatedAt, answers, expires: Date.now() + 30 * 60_000 });
    }
    await send((lang) => {
      const T = TEXT[lang];
      const app = st.app || store.titles.get(blockId) || T.program;
      const state = why === "blocked" ? (T.kind[st.kind ?? ""] ?? T.waiting) : T.done;
      return {
      title: `${where.session.label}: ${state}`,
      body: st.msg ? `${app} — ${st.msg}` : app,
      tag: blockId,
      sessionId: where.session.session_id,
      windowId: where.window.window_id,
      blockId,
      token,
      actions: answers.map(({ action }) => ({ action, title: T[action] })),
      };
    });
  }

  // Prompts that a notification offered buttons for, by a token sent along
  // with it. An answer is sent only if the program still shows that prompt.
  type Prompt = { sessionId: string; blockId: string; updatedAt?: string; answers: Answer[]; expires: number };
  const prompts = new Map<string, Prompt>();

  async function act(token: string, action: string): Promise<ActResult> {
    const now = Date.now();
    for (const [k, p] of prompts) if (p.expires < now) prompts.delete(k);
    const p = prompts.get(token);
    const answer = p?.answers.find((a) => a.action === action);
    if (!p || !answer) return { ok: false, reason: "unknown" };
    // One answer per prompt, even if both buttons are tapped at once.
    prompts.delete(token);
    try {
      const res = await rex.call("block.method", { session_id: p.sessionId, block_id: p.blockId, method: "program_status", args: {} });
      const st = pickStatus(res.records ?? []);
      if (st?.status !== "blocked" || st.updatedAt !== p.updatedAt) return { ok: false, reason: "changed" };
      await rex.call("block.method", { session_id: p.sessionId, block_id: p.blockId, method: "write", args: { data: answer.keys } });
      console.log(`answered from a notification: ${action}`);
      return { ok: true };
    } catch (err) {
      prompts.set(token, p);
      console.error(`act failed: ${err}`);
      return { ok: false, reason: "failed" };
    }
  }

  rex.onState((s) => {
    if (s !== "open") return;
    warmUntil = Date.now() + 5000;
    store.load().catch((err) => console.error(`notifier: load failed: ${err}`));
  });
  rex.connect().catch((err) => console.error(`notifier: ${err}`));

  return {
    publicKey: vapid.publicKey,
    async subscribe(sub) {
      // Keep only what sending needs, plus the phone's language.
      const keep = { endpoint: sub.endpoint, keys: { p256dh: String(sub.keys?.p256dh ?? ""), auth: String(sub.keys?.auth ?? "") }, lang: langOf(sub.lang) };
      subs = [...subs.filter((s) => s.endpoint !== sub.endpoint), keep];
      await saveSubs();
    },
    async unsubscribe(endpoint) {
      subs = subs.filter((s) => s.endpoint !== endpoint);
      await saveSubs();
    },
    async test(endpoint) {
      await send((lang) => ({ title: "rex-web", body: TEXT[lang].test, tag: "rex-web-test" }), endpoint);
    },
    act,
  };
}
