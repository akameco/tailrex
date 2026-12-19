import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveStateDir } from "../server/config";
import { buildWeb } from "./build";
import { installAppBundleAtomically } from "./build-app";
import { buildVtIfNeeded } from "./build-vt";
import { runCli } from "./cli";
import { resolveStableBunPath } from "./launchd";

const root = join(import.meta.dir, "..");
const args = process.argv.slice(2);
const firstArg = args[0] ?? "";
const command =
  firstArg.startsWith("-") || firstArg === "" ? "setup" : firstArg;
const restArgs =
  command === "setup" && firstArg.startsWith("-") ? args : args.slice(1);

const stateDir = resolveStateDir();
const appDir = join(stateDir, "app");

function ensureDeps(): void {
  const frozen = Bun.spawnSync(["bun", "install", "--frozen-lockfile"], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (frozen.exitCode === 0) return;
  const fallback = Bun.spawnSync(["bun", "install"], {
    cwd: root,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (fallback.exitCode !== 0) {
    console.error("bun install failed");
    process.exit(1);
  }
}

function writeCliWrapper(targetAppDir: string): string {
  const binDir = join(stateDir, "bin");
  mkdirSync(binDir, { recursive: true, mode: 0o700 });
  const wrapperPath = join(binDir, "tailrex");
  const bunPath = resolveStableBunPath({ appDir: targetAppDir });
  const content = `#!/bin/sh
export TAILREX_INSTALL_DIR="${targetAppDir}"
export TAILREX_BUN_BIN="${bunPath}"
exec "${bunPath}" "${join(targetAppDir, "cli.js")}" "$@"
`;
  writeFileSync(wrapperPath, content, { mode: 0o755 });
  chmodSync(wrapperPath, 0o755);
  return wrapperPath;
}

if (command === "setup") {
  if (process.platform !== "darwin") {
    console.error("tailrex runs next to Rex on macOS.");
    process.exit(1);
  }
  const vtStatus = await buildVtIfNeeded(join(root, "vt"));
  console.log(
    vtStatus === "skipped"
      ? "✓ libghostty-vt (wasm) is up to date"
      : "✓ built libghostty-vt",
  );

  ensureDeps();
  await buildWeb(root);

  const info = await installAppBundleAtomically({ root, targetDir: appDir });
  const wrapper = writeCliWrapper(appDir);
  console.log(
    `✓ installed app bundle ${info.version} (${info.commit}) into ${appDir}`,
  );
  console.log(`✓ installed CLI wrapper at ${wrapper}`);

  await runCli(["setup", "--legacy-dir", join(root, ".tailrex"), ...restArgs], {
    appDir,
    stateDir,
  });
} else {
  const resolvedAppDir = existsSync(join(appDir, "server.js")) ? appDir : root;
  await runCli([command, ...restArgs], { appDir: resolvedAppDir, stateDir });
}
