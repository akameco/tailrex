import { afterAll } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Tests that create Rex sessions must not reach the user's Rex: its tabs show up on their clients,
// and the installed rex-web server pushes notifications for them to their phone.
const dir = mkdtempSync(join(tmpdir(), "rex-web-test-rex-"));
const socketPath = join(dir, "rex.sock");
process.env.REX_WEB_SOCKET = socketPath;

const rexBin = Bun.which("rex");
const server = rexBin
  ? Bun.spawn(
      [
        rexBin,
        "server",
        "run",
        "--listen",
        `unix://${socketPath}`,
        "--state-dir",
        join(dir, "state"),
        "--restore=false",
      ],
      { stdout: "ignore", stderr: "ignore" },
    )
  : null;

afterAll(async () => {
  server?.kill();
  await server?.exited;
  rmSync(dir, { recursive: true, force: true });
});

async function waitForSocket(timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (
    !existsSync(socketPath) &&
    server?.exitCode === null &&
    Date.now() < deadline
  )
    await Bun.sleep(50);
}

await waitForSocket();
