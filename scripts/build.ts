import { $ } from "bun";
import { cp, mkdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";
import { BUNDLED_FONTS, FONT_DIR, fontFaceFiles, fontLicenseFile } from "../web/src/core/fonts";
import { stampVersion } from "../web/src/core/shell-version";

const STATIC_FILES = ["index.html", "style.css", "manifest.webmanifest", "icon.svg", "icon-maskable.svg", "icon-badge.svg"];
const VERSIONED_FILES = ["index.html", "app.js", "style.css", "sw.js", "rexvt.wasm", "manifest.webmanifest", "icon-badge-96.png"];
const PWA_ICONS: readonly { name: string; sizes: readonly number[]; monochrome?: boolean }[] = [
  { name: "icon", sizes: [512, 192] },
  { name: "icon-maskable", sizes: [512, 192] },
  { name: "icon-badge", sizes: [96], monochrome: true },
];
const LARGE_ICON_PX = 512;
const VERSION_LENGTH = 12;

const exists = (path: string) => Bun.file(path).exists();

async function isOutdated(output: string, source: string) {
  if (!(await exists(output))) return true;
  const [outputStat, sourceStat] = await Promise.all([stat(output), stat(source)]);
  return outputStat.mtimeMs < sourceStat.mtimeMs;
}

async function bundle(root: string, dist: string, entrypoint: string, output: string) {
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

export type DecodedPng = {
  width: number;
  height: number;
  colorType: number;
  bpp: number;
  px: Uint8Array;
};

function paethPredictor(a: number, b: number, c: number) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

export function decodePng(buf: Uint8Array): DecodedPng {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat: Uint8Array[] = [];

  while (offset < buf.length) {
    const len = view.getUint32(offset);
    const type = String.fromCharCode(buf[offset + 4]!, buf[offset + 5]!, buf[offset + 6]!, buf[offset + 7]!);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === "IHDR") {
      const ihdr = new DataView(data.buffer, data.byteOffset, data.byteLength);
      width = ihdr.getUint32(0);
      height = ihdr.getUint32(4);
      colorType = data[9]!;
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + len;
  }

  if (colorType !== 2 && colorType !== 6) {
    throw new Error(`Unsupported PNG color type: ${colorType}`);
  }

  const raw = inflateSync(Buffer.concat(idat));
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const px = new Uint8Array(width * height * bpp);

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const rowStart = y * (stride + 1) + 1;
    const outStart = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[rowStart + x]!;
      const a = x >= bpp ? px[outStart + x - bpp]! : 0;
      const b = y > 0 ? px[outStart - stride + x]! : 0;
      const c = x >= bpp && y > 0 ? px[outStart - stride + x - bpp]! : 0;
      let recon = val;
      if (filter === 1) recon = (val + a) & 0xff;
      else if (filter === 2) recon = (val + b) & 0xff;
      else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) recon = (val + paethPredictor(a, b, c)) & 0xff;
      px[outStart + x] = recon;
    }
  }

  return { width, height, colorType, bpp, px };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, "ascii");
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = width * 4;
  const raw = Buffer.alloc(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + stride)] = 0;
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (1 + stride) + 1);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", new Uint8Array(0)),
  ]);
}

async function renderSvgWithQuickLook(iconWorkDir: string, svg: string, png: string, name: string, monochrome: boolean) {
  await mkdir(iconWorkDir, { recursive: true });
  if (!monochrome) {
    await $`qlmanage -t -s ${LARGE_ICON_PX} -o ${iconWorkDir} ${svg}`.quiet().nothrow();
    const rendered = join(iconWorkDir, `${name}.svg.png`);
    if (await exists(rendered)) await cp(rendered, png);
    else console.warn(`could not render web/${name}-${LARGE_ICON_PX}.png`);
    return;
  }

  const rawSvg = await Bun.file(svg).text();
  const matteSvgText = rawSvg.replace(/<svg\b[^>]*>/, (tag) => `${tag}<rect width="512" height="512" fill="#000"/>`);
  const matteSvg = join(iconWorkDir, `${name}-matte.svg`);
  await Bun.write(matteSvg, matteSvgText);
  await $`qlmanage -t -s ${LARGE_ICON_PX} -o ${iconWorkDir} ${matteSvg}`.quiet().nothrow();
  const rendered = join(iconWorkDir, `${name}-matte.svg.png`);
  if (!(await exists(rendered))) {
    console.warn(`could not render web/${name}-${LARGE_ICON_PX}.png`);
    return;
  }
  const src = decodePng(await Bun.file(rendered).bytes());
  const rgba = new Uint8Array(src.width * src.height * 4);
  for (let i = 0; i < src.width * src.height; i++) {
    rgba[i * 4] = 255;
    rgba[i * 4 + 1] = 255;
    rgba[i * 4 + 2] = 255;
    rgba[i * 4 + 3] = src.px[i * src.bpp]!;
  }
  await Bun.write(png, encodeRgbaPng(src.width, src.height, rgba));
}

async function shipPwaIcon(root: string, dist: string, iconWorkDir: string, name: string, sizes: readonly number[], monochrome = false) {
  const svg = join(root, `web/${name}.svg`);
  const png = join(root, `web/${name}-${LARGE_ICON_PX}.png`);
  if (await isOutdated(png, svg)) await renderSvgWithQuickLook(iconWorkDir, svg, png, name, monochrome);
  if (!(await exists(png))) return;
  for (const size of sizes) {
    const out = join(dist, `${name}-${size}.png`);
    if (size === LARGE_ICON_PX) {
      await cp(png, out);
      continue;
    }
    await $`sips -z ${size} ${size} ${png} --out ${out}`.quiet().nothrow();
    if (!(await exists(out))) await cp(png, out);
  }
}

async function shipFonts(root: string, dist: string) {
  await mkdir(join(dist, FONT_DIR), { recursive: true });
  for (const font of BUNDLED_FONTS) {
    const source = join(root, "node_modules/@fontsource", font.id);
    for (const { file } of fontFaceFiles(font)) await cp(join(source, "files", file), join(dist, FONT_DIR, file));
    await cp(join(source, "LICENSE"), join(dist, FONT_DIR, fontLicenseFile(font)));
  }
}

async function writeContentVersion(dist: string) {
  const hash = new Bun.CryptoHasher("sha256");
  const fonts = BUNDLED_FONTS.flatMap((font) => fontFaceFiles(font).map(({ file }) => join(FONT_DIR, file)));
  for (const file of [...VERSIONED_FILES, ...fonts]) hash.update(await Bun.file(join(dist, file)).arrayBuffer());
  const version = hash.digest("hex").slice(0, VERSION_LENGTH);
  await Bun.write(join(dist, "version.json"), JSON.stringify({ version }));
  const index = join(dist, "index.html");
  await Bun.write(index, stampVersion(await Bun.file(index).text(), version));
}

export async function buildWeb(root = join(import.meta.dir, "..")) {
  const dist = join(root, "dist");
  const wasm = join(root, "vt/zig-out/bin/rexvt.wasm");
  const iconWorkDir = join(tmpdir(), "rex-web-icon");

  if (!(await exists(wasm))) {
    console.error("vt/zig-out/bin/rexvt.wasm is missing. Run: bun run build:vt");
    process.exit(1);
  }

  await rm(dist, { recursive: true, force: true });
  await mkdir(dist, { recursive: true });
  await bundle(root, dist, "web/src/main.ts", "app.js");
  await bundle(root, dist, "web/sw/sw.ts", "sw.js");
  await Promise.all(STATIC_FILES.map((file) => cp(join(root, "web", file), join(dist, file))));
  await cp(wasm, join(dist, "rexvt.wasm"));
  await shipFonts(root, dist);
  for (const { name, sizes, monochrome } of PWA_ICONS) await shipPwaIcon(root, dist, iconWorkDir, name, sizes, monochrome);
  await writeContentVersion(dist);

  console.log(`built ${dist}`);
}

if (import.meta.main) {
  await buildWeb();
}
