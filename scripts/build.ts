import { $ } from "bun";
import { cp, mkdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const dist = join(root, "dist");
const wasm = join(root, "vt/zig-out/bin/rexvt.wasm");
const iconWorkDir = join(root, ".rex-web/icon");

const STATIC_FILES = ["index.html", "style.css", "manifest.webmanifest", "icon.svg", "icon-maskable.svg"];
const VERSIONED_FILES = ["index.html", "app.js", "style.css", "sw.js", "rexvt.wasm", "manifest.webmanifest"];
const PWA_ICONS = ["icon", "icon-maskable"];
const LARGE_ICON_PX = 512;
const SMALL_ICON_PX = 192;
const VERSION_LENGTH = 12;

const exists = (path: string) => Bun.file(path).exists();

async function isOutdated(output: string, source: string) {
  if (!(await exists(output))) return true;
  const [outputStat, sourceStat] = await Promise.all([stat(output), stat(source)]);
  return outputStat.mtimeMs < sourceStat.mtimeMs;
}

async function bundle(entrypoint: string, output: string) {
  const result = await Bun.build({
    entrypoints: [join(root, entrypoint)],
    outdir: dist,
    naming: output,
    target: "browser",
    minify: true,
    sourcemap: "linked",
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }
}

async function renderSvgWithQuickLook(svg: string, png: string, name: string) {
  await mkdir(iconWorkDir, { recursive: true });
  await $`qlmanage -t -s ${LARGE_ICON_PX} -o ${iconWorkDir} ${svg}`.quiet().nothrow();
  const rendered = join(iconWorkDir, `${name}.svg.png`);
  if (await exists(rendered)) await cp(rendered, png);
  else console.warn(`could not render web/${name}-${LARGE_ICON_PX}.png`);
}

async function shipPwaIcon(name: string) {
  const svg = join(root, `web/${name}.svg`);
  const png = join(root, `web/${name}-${LARGE_ICON_PX}.png`);
  if (await isOutdated(png, svg)) await renderSvgWithQuickLook(svg, png, name);
  if (!(await exists(png))) return;
  await cp(png, join(dist, `${name}-${LARGE_ICON_PX}.png`));
  const smallPng = join(dist, `${name}-${SMALL_ICON_PX}.png`);
  await $`sips -z ${SMALL_ICON_PX} ${SMALL_ICON_PX} ${png} --out ${smallPng}`.quiet().nothrow();
  if (!(await exists(smallPng))) await cp(png, smallPng);
}

async function writeContentVersion() {
  const hash = new Bun.CryptoHasher("sha256");
  for (const file of VERSIONED_FILES) hash.update(await Bun.file(join(dist, file)).arrayBuffer());
  await Bun.write(join(dist, "version.json"), JSON.stringify({ version: hash.digest("hex").slice(0, VERSION_LENGTH) }));
}

if (!(await exists(wasm))) {
  console.error("vt/zig-out/bin/rexvt.wasm is missing. Run: bun run build:vt");
  process.exit(1);
}

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
await bundle("web/src/main.ts", "app.js");
await bundle("web/sw/sw.ts", "sw.js");
await Promise.all(STATIC_FILES.map((file) => cp(join(root, "web", file), join(dist, file))));
await cp(wasm, join(dist, "rexvt.wasm"));
for (const name of PWA_ICONS) await shipPwaIcon(name);
await writeContentVersion();

console.log(`built ${dist}`);
