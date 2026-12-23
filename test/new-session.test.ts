import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rexSocketPath, rexSocketUrl } from "../server/rexsocket";
import { RexControl, type SessionCreated } from "../web/src/rex";

const sock = rexSocketPath();
const rexIsRunning = existsSync(sock);
const sockLinkDir = rexIsRunning
  ? mkdtempSync(join(tmpdir(), "tailrex-new-session-sock-"))
  : "";

let rex: RexControl | undefined;

beforeAll(async () => {
  if (!rexIsRunning) return;
  rex = new RexControl(rexSocketUrl(sock, sockLinkDir)("/api/control"), {
    name: "tailrex-test",
    version: "0",
    platform: "other",
  });
  await rex.connect();
});

afterAll(() => {
  rex?.close();
  if (sockLinkDir) rmSync(sockLinkDir, { recursive: true, force: true });
});

async function createUnnamedSession() {
  const { session_id } = await rex!.call<SessionCreated>("session.create", {
    initial_windows: [
      { layout: { block: { flavor: "com.superlogical.terminal.shell" } } },
    ],
  });
  return session_id;
}

async function closeSession(sessionId: string) {
  await rex!.call("session.attach", { session_id: sessionId });
  await rex!.call("session.destroy", { session_id: sessionId });
}

async function labelOf(sessionId: string) {
  const { sessions } = await rex!.call<{
    sessions: { session_id: string; label?: string }[];
  }>("session.list");
  return sessions.find((s) => s.session_id === sessionId)?.label;
}

test.skipIf(!rexIsRunning)(
  "Rex gives each session created without a label its own name",
  async () => {
    const first = await createUnnamedSession();
    const second = await createUnnamedSession();
    const labels = [await labelOf(first), await labelOf(second)];
    await closeSession(first);
    await closeSession(second);

    expect(labels[0]).toBeTruthy();
    expect(labels[1]).toBeTruthy();
    expect(labels[0]).not.toBe(labels[1]);
  },
);
