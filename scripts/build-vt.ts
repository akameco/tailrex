import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join, relative } from "node:path";

export const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d] as const;
export const MIN_ZIG_VERSION = "0.17.0";

export function hasWasmMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= WASM_MAGIC.length &&
    WASM_MAGIC.every((byte, index) => bytes[index] === byte)
  );
}

function parseSemverTuple(raw: string): [number, number, number] | null {
  const match = raw.trim().match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function checkZigVersion(raw: string, min = MIN_ZIG_VERSION): boolean {
  const actual = parseSemverTuple(raw);
  const expected = parseSemverTuple(min);
  if (!actual || !expected) return false;
  for (let i = 0; i < 3; i++) {
    if (actual[i]! > expected[i]!) return true;
    if (actual[i]! < expected[i]!) return false;
  }
  return true;
}

async function collectFiles(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  return Array.fromAsync(
    new Bun.Glob("**/*").scan({ cwd: dir, absolute: true, onlyFiles: true }),
  );
}

export async function computeVtHash(vtDir: string): Promise<string> {
  const candidates = [
    join(vtDir, "build.zig"),
    join(vtDir, "build.zig.zon"),
    ...(await collectFiles(join(vtDir, "src"))),
  ];
  const existing = candidates.filter((filePath) => existsSync(filePath));
  const sorted = existing
    .map((filePath) => ({
      filePath,
      rel: relative(vtDir, filePath).replace(/\\/g, "/"),
    }))
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  const contents = await Promise.all(
    sorted.map((item) => Bun.file(item.filePath).bytes()),
  );
  const hash = new Bun.CryptoHasher("sha256");
  for (let i = 0; i < sorted.length; i++) {
    hash.update(`${sorted[i]!.rel}\0`);
    hash.update(contents[i]!);
    hash.update("\0");
  }
  return hash.digest("hex");
}

export const wasmOutputPath = (vtDir: string) =>
  join(vtDir, "zig-out/bin/rexvt.wasm");
export const wasmHashPath = (vtDir: string) =>
  join(vtDir, "zig-out/bin/rexvt.wasm.sha256");

export async function isVtUpToDate(vtDir: string): Promise<boolean> {
  const wasmPath = wasmOutputPath(vtDir);
  const hashPath = wasmHashPath(vtDir);
  if (!existsSync(wasmPath) || !existsSync(hashPath)) return false;
  const [wasmHeader, recordedHash, currentHash] = await Promise.all([
    Bun.file(wasmPath).slice(0, WASM_MAGIC.length).bytes(),
    Bun.file(hashPath)
      .text()
      .then((text) => text.trim()),
    computeVtHash(vtDir),
  ]);
  return hasWasmMagic(wasmHeader) && recordedHash === currentHash;
}

function readInstalledZigVersion(): string | null {
  const proc = Bun.spawnSync(["zig", "version"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) return null;
  return proc.stdout.toString().trim();
}

export function ensureZig(): void {
  if (Bun.which("zig") === null) {
    if (Bun.which("brew") === null) {
      throw new Error(
        `zig isn't installed. Install zig ${MIN_ZIG_VERSION} or newer from https://ziglang.org/download/ and run again.`,
      );
    }
    console.log("zig isn't installed: installing it with Homebrew…");
    const installed = Bun.spawnSync(["brew", "install", "zig"], {
      stdout: "inherit",
      stderr: "inherit",
    });
    if (installed.exitCode !== 0) throw new Error("brew install zig failed");
  }

  const version = readInstalledZigVersion();
  if (!version || !checkZigVersion(version)) {
    throw new Error(
      `zig ${MIN_ZIG_VERSION}+ is required (found: ${version ?? "unknown"}).`,
    );
  }
}

export async function buildVtIfNeeded(
  vtDir: string,
  options: { force?: boolean } = {},
): Promise<"skipped" | "built"> {
  if (!options.force && (await isVtUpToDate(vtDir))) {
    return "skipped";
  }

  ensureZig();
  console.log(
    "Building libghostty-vt with zig (the first build downloads Ghostty's source)…",
  );
  const proc = Bun.spawnSync(["zig", "build", "--release=small"], {
    cwd: vtDir,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (proc.exitCode !== 0) throw new Error("zig build failed");

  const wasmPath = wasmOutputPath(vtDir);
  if (
    !existsSync(wasmPath) ||
    !hasWasmMagic(await Bun.file(wasmPath).slice(0, WASM_MAGIC.length).bytes())
  ) {
    throw new Error(`invalid wasm output at ${wasmPath}`);
  }

  const hashPath = wasmHashPath(vtDir);
  await mkdir(join(vtDir, "zig-out/bin"), { recursive: true });
  await Bun.write(hashPath, `${await computeVtHash(vtDir)}\n`);
  return "built";
}

if (import.meta.main) {
  const force = process.argv.includes("--force");
  const vtDir = join(import.meta.dir, "..", "vt");
  const result = await buildVtIfNeeded(vtDir, { force });
  console.log(
    result === "skipped"
      ? "libghostty-vt (wasm) is up to date"
      : "built libghostty-vt",
  );
}
