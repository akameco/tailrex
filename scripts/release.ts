import { existsSync } from "node:fs";
import { chmod, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildAppBundle, resolvePackageVersion } from "./build-app";
import { buildVtIfNeeded } from "./build-vt";
import { buildWeb } from "./build";
import { renderBrewWrapper, renderFormula } from "./formula";

export type ReleaseCliOptions = {
  version?: string;
  outDir?: string;
  repoSlug: string;
  tapRepo: string;
  localFormula: boolean;
  publish: boolean;
  dryRun: boolean;
  skipCheck: boolean;
  skipTap: boolean;
  allowDirty: boolean;
};

export type PublishStep = {
  id: string;
  description: string;
  cmd: string[];
};

export const bottleFilename = (version: string) =>
  `tailrex-${version}.all.bottle.tar.gz`;

function flagValue(args: readonly string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx < 0) return undefined;
  const value = args[idx + 1];
  return value && !value.startsWith("--") ? value : undefined;
}

export function parseReleaseArgs(args: readonly string[]): ReleaseCliOptions {
  return {
    version: flagValue(args, "--version"),
    outDir: flagValue(args, "--out"),
    repoSlug: flagValue(args, "--repo") ?? "akameco/tailrex",
    tapRepo: flagValue(args, "--tap") ?? "akameco/homebrew-tap",
    localFormula: args.includes("--local-formula"),
    publish: args.includes("--publish"),
    dryRun: args.includes("--dry-run"),
    skipCheck: args.includes("--skip-check"),
    skipTap: args.includes("--skip-tap"),
    allowDirty: args.includes("--allow-dirty"),
  };
}

async function sha256Hex(filePath: string): Promise<string> {
  const hash = new Bun.CryptoHasher("sha256");
  hash.update(await readFile(filePath));
  return hash.digest("hex");
}

function runChecked(cmd: string[], cwd: string): void {
  const proc = Bun.spawnSync(cmd, {
    cwd,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (proc.exitCode !== 0)
    throw new Error(`command failed (${proc.exitCode}): ${cmd.join(" ")}`);
}

function runCaptured(cmd: string[], cwd: string) {
  const proc = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  return {
    ok: proc.exitCode === 0,
    out: proc.stdout.toString(),
    err: proc.stderr.toString(),
  };
}

export async function writeTarGz(
  stageDir: string,
  tarballPath: string,
): Promise<void> {
  const paths: string[] = [];
  for await (const rel of new Bun.Glob("**/*").scan({
    cwd: stageDir,
    onlyFiles: true,
    dot: true,
  })) {
    paths.push(rel);
  }
  paths.sort();
  const entries = Object.fromEntries(
    await Promise.all(
      paths.map(
        async (rel) =>
          [rel, await Bun.file(join(stageDir, rel)).bytes()] as const,
      ),
    ),
  );
  await Bun.Archive.write(tarballPath, entries, { compress: "gzip" });
}

export async function writeBottleTarGz(options: {
  bundleDir: string;
  version: string;
  bottlePath: string;
  builtAt?: string;
}): Promise<void> {
  const bottleStageRoot = join(
    tmpdir(),
    `tailrex-bottle-${crypto.randomUUID()}`,
  );
  const kegDir = join(bottleStageRoot, "tailrex", options.version);
  const libexecDir = join(kegDir, "libexec");
  const binDir = join(kegDir, "bin");
  const wrapperPath = join(binDir, "tailrex");
  const timestamp = Math.floor(
    (options.builtAt ? Date.parse(options.builtAt) : Date.now()) / 1000,
  );

  try {
    await mkdir(libexecDir, { recursive: true });
    await mkdir(binDir, { recursive: true });
    await cp(options.bundleDir, libexecDir, { recursive: true });
    await writeFile(wrapperPath, renderBrewWrapper(), "utf8");
    await chmod(wrapperPath, 0o755);

    const receipt = {
      homebrew_version: "5.0.0",
      used_options: [],
      unused_options: [],
      built_as_bottle: true,
      poured_from_bottle: false,
      loaded_from_api: false,
      installed_on_request: true,
      changed_files: [],
      time: timestamp,
      source_modified_time: timestamp,
      compiler: "clang",
      aliases: [],
      runtime_dependencies: [],
      source: {
        spec: "stable",
        versions: {
          stable: options.version,
          head: null,
          version_scheme: 0,
          compatibility_version: null,
        },
        path: null,
        tap_git_head: null,
        tap: "akameco/tap",
      },
      arch: "all",
      built_on: null,
    };
    await writeFile(
      join(kegDir, "INSTALL_RECEIPT.json"),
      `${JSON.stringify(receipt, null, 2)}\n`,
      "utf8",
    );

    const proc = Bun.spawnSync(
      ["tar", "-czf", options.bottlePath, "-C", bottleStageRoot, "tailrex"],
      {
        env: { ...process.env, COPYFILE_DISABLE: "1" },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    if (proc.exitCode !== 0) {
      throw new Error(
        `tar failed (${proc.exitCode}): ${proc.stderr.toString().trim()}`,
      );
    }
  } finally {
    await rm(bottleStageRoot, { recursive: true, force: true });
  }
}

export function assertReleaseVersionMatchesPackage(
  root: string,
  requestedVersion?: string,
): void {
  const packageVersion = resolvePackageVersion(root);
  const releaseVersion = resolvePackageVersion(root, requestedVersion);
  if (releaseVersion !== packageVersion) {
    throw new Error(
      `release version ${releaseVersion} does not match package.json ${packageVersion} (bump package.json first)`,
    );
  }
}

export async function createReleaseArtifacts(
  options: {
    root?: string;
    outDir?: string;
    version?: string;
    repoSlug?: string;
    localFormula?: boolean;
  } = {},
) {
  const root = options.root ?? join(import.meta.dir, "..");
  assertReleaseVersionMatchesPackage(root, options.version);
  const outDir = resolve(root, options.outDir ?? "release");
  const version = resolvePackageVersion(root, options.version);
  const repoSlug = options.repoSlug ?? "akameco/tailrex";
  const tarballName = `tailrex-v${version}.tar.gz`;
  const tarballPath = join(outDir, tarballName);
  const bottleName = bottleFilename(version);
  const bottlePath = join(outDir, bottleName);
  const checksumsPath = join(outDir, "SHA256SUMS.txt");
  const formulaPath = join(outDir, "tailrex.rb");
  const localFormulaPath = options.localFormula
    ? join(outDir, "tailrex-local.rb")
    : undefined;

  await buildVtIfNeeded(join(root, "vt"));
  await buildWeb(root);

  const stageDir = join(tmpdir(), `tailrex-release-${crypto.randomUUID()}`);
  try {
    const info = await buildAppBundle({ root, outDir: stageDir, version });
    await rm(outDir, { recursive: true, force: true });
    await mkdir(outDir, { recursive: true });

    await writeTarGz(stageDir, tarballPath);
    await writeBottleTarGz({
      bundleDir: stageDir,
      version,
      bottlePath,
      builtAt: info.builtAt,
    });

    const sha256 = await sha256Hex(tarballPath);
    const bottleSha256 = await sha256Hex(bottlePath);
    await writeFile(
      checksumsPath,
      `${sha256}  ${tarballName}\n${bottleSha256}  ${bottleName}\n`,
      "utf8",
    );

    const homepage = `https://github.com/${repoSlug}`;
    const releaseBaseUrl = `https://github.com/${repoSlug}/releases/download/v${version}`;
    const url = `${releaseBaseUrl}/${tarballName}`;
    await writeFile(
      formulaPath,
      renderFormula({
        version,
        url,
        sha256,
        homepage,
        bottle: { rootUrl: releaseBaseUrl, sha256: bottleSha256 },
      }),
      "utf8",
    );

    if (localFormulaPath) {
      await writeFile(
        localFormulaPath,
        renderFormula({
          version,
          url: `file://${tarballPath}`,
          sha256,
          homepage,
          bottle: { rootUrl: `file://${outDir}`, sha256: bottleSha256 },
        }),
        "utf8",
      );
    }

    return {
      info,
      outDir,
      tarballPath,
      bottlePath,
      checksumsPath,
      formulaPath,
      localFormulaPath,
      sha256,
      bottleSha256,
    };
  } finally {
    await rm(stageDir, { recursive: true, force: true });
  }
}

export function planPublishSteps(options: {
  tag: string;
  version: string;
  tarballPath: string;
  bottlePath?: string;
  checksumsPath: string;
  formulaPath: string;
  repoSlug: string;
  tapRepo: string;
  skipTap?: boolean;
}): PublishStep[] {
  const assets = [
    options.tarballPath,
    ...(options.bottlePath ? [options.bottlePath] : []),
    options.checksumsPath,
  ];
  const steps: PublishStep[] = [
    {
      id: "git-tag",
      description: `Ensure git tag ${options.tag} exists`,
      cmd: ["git", "tag", options.tag],
    },
    {
      id: "git-push-tag",
      description: `Push git tag ${options.tag} to origin`,
      cmd: ["git", "push", "origin", options.tag],
    },
    {
      id: "gh-release",
      description: `Create or update GitHub Release ${options.tag} on ${options.repoSlug}`,
      cmd: [
        "gh",
        "release",
        "create",
        options.tag,
        ...assets,
        "-R",
        options.repoSlug,
        "--title",
        options.tag,
        "--generate-notes",
      ],
    },
  ];

  if (!options.skipTap) {
    steps.push(
      {
        id: "tap-clone",
        description: `Clone ${options.tapRepo} into a temporary directory`,
        cmd: ["gh", "repo", "clone", options.tapRepo, "<tmp-tap>"],
      },
      {
        id: "tap-push",
        description: `Update Formula/tailrex.rb from ${options.formulaPath} and push v${options.version}`,
        cmd: ["git", "push"],
      },
    );
  }

  return steps;
}

export async function publishRelease(
  options: Partial<ReleaseCliOptions> & { root?: string } = {},
) {
  const root = options.root ?? join(import.meta.dir, "..");
  const repoSlug = options.repoSlug ?? "akameco/tailrex";
  const tapRepo = options.tapRepo ?? "akameco/homebrew-tap";
  const dryRun = Boolean(options.dryRun);
  const skipCheck = Boolean(options.skipCheck);
  const skipTap = Boolean(options.skipTap);
  const allowDirty = Boolean(options.allowDirty);

  assertReleaseVersionMatchesPackage(root, options.version);

  if (!allowDirty) {
    const status = runCaptured(["git", "status", "--porcelain"], root);
    if (!status.ok) throw new Error(`git status failed: ${status.err}`);
    if (status.out.trim().length > 0) {
      throw new Error(
        "working tree has uncommitted changes (commit first or pass --allow-dirty)",
      );
    }
  }

  if (!skipCheck) {
    console.log("Running bun run check…");
    runChecked(["bun", "run", "check"], root);
  }

  const artifacts = await createReleaseArtifacts({
    root,
    outDir: options.outDir,
    version: options.version,
    repoSlug,
    localFormula: options.localFormula,
  });

  const tag = `v${artifacts.info.version}`;
  const steps = planPublishSteps({
    tag,
    version: artifacts.info.version,
    tarballPath: artifacts.tarballPath,
    bottlePath: artifacts.bottlePath,
    checksumsPath: artifacts.checksumsPath,
    formulaPath: artifacts.formulaPath,
    repoSlug,
    tapRepo,
    skipTap,
  });

  if (dryRun) {
    console.log(
      `\n[dry-run] release ${artifacts.info.version} (${artifacts.info.commit})`,
    );
    console.log(`  tarball: ${artifacts.tarballPath}`);
    console.log(`  bottle:  ${artifacts.bottlePath}`);
    console.log(`  formula: ${artifacts.formulaPath}`);
    if (artifacts.localFormulaPath)
      console.log(`  local:   ${artifacts.localFormulaPath}`);
    console.log("Planned steps:");
    for (const step of steps) {
      console.log(`  - ${step.description}: ${step.cmd.join(" ")}`);
    }
    return { artifacts, tag, steps, dryRun: true as const };
  }

  if (Bun.which("gh") === null)
    throw new Error("gh CLI is required for --publish");
  const auth = runCaptured(["gh", "auth", "status"], root);
  if (!auth.ok) throw new Error("gh is not authenticated. Run: gh auth login");

  const hasTag = runCaptured(
    ["git", "rev-parse", "--verify", "--quiet", `refs/tags/${tag}`],
    root,
  );
  if (!hasTag.ok) runChecked(["git", "tag", tag], root);
  runChecked(["git", "push", "origin", tag], root);

  const existingRelease = runCaptured(
    ["gh", "release", "view", tag, "-R", repoSlug],
    root,
  );
  const assets = [
    artifacts.tarballPath,
    artifacts.bottlePath,
    artifacts.checksumsPath,
  ];
  if (existingRelease.ok) {
    runChecked(
      ["gh", "release", "upload", tag, ...assets, "-R", repoSlug, "--clobber"],
      root,
    );
  } else {
    runChecked(
      [
        "gh",
        "release",
        "create",
        tag,
        ...assets,
        "-R",
        repoSlug,
        "--title",
        tag,
        "--generate-notes",
      ],
      root,
    );
  }

  if (!skipTap) {
    const tapDir = join(tmpdir(), `tailrex-tap-${crypto.randomUUID()}`);
    try {
      runChecked(["gh", "repo", "clone", tapRepo, tapDir], root);
      const formulaDir = join(tapDir, "Formula");
      await mkdir(formulaDir, { recursive: true });
      const destFormula = join(formulaDir, "tailrex.rb");
      await cp(artifacts.formulaPath, destFormula);

      const dirtyTap = runCaptured(
        ["git", "status", "--porcelain", "Formula/tailrex.rb"],
        tapDir,
      );
      if (dirtyTap.out.trim().length > 0 || !existsSync(destFormula)) {
        runChecked(["git", "add", "Formula/tailrex.rb"], tapDir);
        runChecked(
          ["git", "commit", "-m", `tailrex ${artifacts.info.version}`],
          tapDir,
        );
        runChecked(["git", "push"], tapDir);
      } else {
        console.log(`${tapRepo} Formula/tailrex.rb is already up to date.`);
      }
    } finally {
      await rm(tapDir, { recursive: true, force: true });
    }
  }

  return { artifacts, tag, steps, dryRun: false as const };
}

if (import.meta.main) {
  const opts = parseReleaseArgs(process.argv.slice(2));
  if (opts.publish) {
    const res = await publishRelease(opts);
    if (!res.dryRun) {
      console.log(`published ${res.tag} to ${opts.repoSlug}`);
    }
  } else {
    const result = await createReleaseArtifacts({
      version: opts.version,
      outDir: opts.outDir,
      repoSlug: opts.repoSlug,
      localFormula: opts.localFormula,
    });
    console.log(`release ${result.info.version} (${result.info.commit}):`);
    console.log(`  tarball: ${result.tarballPath}`);
    console.log(`  sha256:  ${result.sha256}`);
    console.log(`  bottle:  ${result.bottlePath}`);
    console.log(`  bsha256: ${result.bottleSha256}`);
    if (result.localFormulaPath)
      console.log(`  local:   ${result.localFormulaPath}`);
  }
}
