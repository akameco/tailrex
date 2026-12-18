import { FONT_DIR, bundledFont, fontFaceFiles } from "./core/fonts";

const WAIT_FOR_FONT_MS = 1500;
const loading = new Map<string, Promise<void>>();

async function load(id: string) {
  const font = bundledFont(id);
  if (!font) return;
  const faces = fontFaceFiles(font).map(({ weight, style, file }) => new FontFace(font.family, `url("./${FONT_DIR}/${file}")`, { weight: String(weight), style }));
  for (const face of faces) document.fonts.add(face);
  await Promise.all(faces.map((face) => face.load()));
}

export function loadFont(id: string) {
  let pending = loading.get(id);
  if (!pending) {
    pending = load(id).catch(() => {
      loading.delete(id);
    });
    loading.set(id, pending);
  }
  return pending;
}

export const fontReadySoon = (id: string) => Promise.race([loadFont(id), new Promise<void>((resolve) => setTimeout(resolve, WAIT_FOR_FONT_MS))]);
