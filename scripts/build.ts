// Bundles web/ into dist/: app.js, static files, and the wasm module.
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const dist = join(root, "dist");
const wasm = join(root, "vt/zig-out/bin/rexvt.wasm");

if (!existsSync(wasm)) {
  console.error("vt/zig-out/bin/rexvt.wasm is missing. Run: bun run build:vt");
  process.exit(1);
}

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const result = await Bun.build({
  entrypoints: [join(root, "web/src/main.ts")],
  outdir: dist,
  naming: "app.js",
  target: "browser",
  minify: true,
  sourcemap: "linked",
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

for (const f of ["index.html", "style.css", "manifest.webmanifest", "icon.svg", "sw.js"]) {
  cpSync(join(root, "web", f), join(dist, f));
}
cpSync(wasm, join(dist, "rexvt.wasm"));

// PNG icons for Android's install prompt, rendered from the SVG once and
// kept in web/ (macOS: qlmanage renders SVG, sips resizes).
const png512 = join(root, "web/icon-512.png");
if (!existsSync(png512)) {
  const tmp = join(root, ".rex-web/icon");
  mkdirSync(tmp, { recursive: true });
  try {
    Bun.spawnSync(["qlmanage", "-t", "-s", "512", "-o", tmp, join(root, "web/icon.svg")]);
    cpSync(join(tmp, "icon.svg.png"), png512);
  } catch {
    console.warn("could not render web/icon-512.png");
  }
}
if (existsSync(png512)) {
  cpSync(png512, join(dist, "icon-512.png"));
  Bun.spawnSync(["sips", "-z", "192", "192", png512, "--out", join(dist, "icon-192.png")]);
}
console.log(`built ${dist}`);
