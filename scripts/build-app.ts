import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { cp, mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

export type BuildInfo = {
  version: string;
  commit: string;
  builtAt: string;
};

export function resolvePackageVersion(
  root: string,
  explicitVersion?: string,
): string {
  if (explicitVersion?.trim()) return explicitVersion.trim().replace(/^v/, "");
  try {
    const pkg = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8"),
    ) as { version?: string };
    return pkg.version?.trim() || "0.1.0";
  } catch {
    return "0.1.0";
  }
}

export function resolveGitCommit(
  root: string,
  explicitCommit?: string,
): string {
  if (explicitCommit?.trim()) return explicitCommit.trim();
  const proc = Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  return proc.exitCode === 0
    ? proc.stdout.toString().trim() || "unknown"
    : "unknown";
}

async function bundleBunTarget(
  entrypoint: string,
  outDir: string,
  naming: string,
): Promise<void> {
  const result = await Bun.build({
    entrypoints: [entrypoint],
    outdir: outDir,
    naming,
    target: "bun",
    minify: true,
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    throw new Error(`failed to bundle ${entrypoint}`);
  }
}

export async function compileStandaloneServer(options: {
  root: string;
  outFile: string;
}): Promise<void> {
  const result = await Bun.build({
    entrypoints: [join(options.root, "server/server.ts")],
    compile: { aot: true, trim: true, outfile: options.outFile },
    minify: true,
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    throw new Error(`failed to compile ${options.outFile}`);
  }
}

export async function buildAppBundle(options: {
  root: string;
  outDir: string;
  version?: string;
  commit?: string;
}): Promise<BuildInfo> {
  const { root, outDir } = options;
  const distSrc = join(root, "dist");
  if (!existsSync(join(distSrc, "index.html"))) {
    throw new Error(`dist/ is missing in ${root}. Run: bun run build:web`);
  }

  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  await Promise.all([
    cp(distSrc, join(outDir, "dist"), {
      recursive: true,
      filter: (src) => !src.endsWith(".map"),
    }),
    bundleBunTarget(join(root, "server/server.ts"), outDir, "server.js"),
    bundleBunTarget(join(root, "scripts/cli.ts"), outDir, "cli.js"),
  ]);

  const info: BuildInfo = {
    version: resolvePackageVersion(root, options.version),
    commit: resolveGitCommit(root, options.commit),
    builtAt: new Date().toISOString(),
  };
  await Bun.write(
    join(outDir, "build-info.json"),
    `${JSON.stringify(info, null, 2)}\n`,
  );
  return info;
}

export async function installAppBundleAtomically(options: {
  root: string;
  targetDir: string;
  version?: string;
  commit?: string;
}): Promise<BuildInfo> {
  const { targetDir } = options;
  const parent = dirname(targetDir);
  mkdirSync(parent, { recursive: true, mode: 0o700 });

  const id = crypto.randomUUID();
  const stagingDir = `${targetDir}.staging-${id}`;
  const backupDir = `${targetDir}.backup-${id}`;

  let movedExisting = false;
  try {
    const info = await buildAppBundle({ ...options, outDir: stagingDir });
    if (existsSync(targetDir)) {
      renameSync(targetDir, backupDir);
      movedExisting = true;
    }
    renameSync(stagingDir, targetDir);
    if (movedExisting) rmSync(backupDir, { recursive: true, force: true });
    return info;
  } catch (error) {
    if (movedExisting && !existsSync(targetDir) && existsSync(backupDir)) {
      renameSync(backupDir, targetDir);
    }
    rmSync(stagingDir, { recursive: true, force: true });
    throw error;
  }
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  const outArgIndex = process.argv.indexOf("--out");
  const outDir =
    outArgIndex >= 0
      ? process.argv[outArgIndex + 1]
      : join(root, ".tailrex-app");
  if (!outDir) {
    console.error("usage: bun scripts/build-app.ts [--compile] [--out <dir>]");
    process.exit(1);
  }
  const info = await buildAppBundle({ root, outDir });
  if (process.argv.includes("--compile")) {
    await compileStandaloneServer({
      root,
      outFile: join(outDir, "tailrex-server"),
    });
  }
  console.log(
    `built app bundle ${info.version} (${info.commit}) into ${outDir}`,
  );
}
