import { FONT_DIR, bundledFont, fontFaceFiles } from "./core/fonts";
import { ICON_FONT, ICON_UNICODE_RANGE } from "./core/icon-font";

const WAIT_FOR_FONT_MS = 1500;
const RETRY_AFTER_MS = 30_000;
const loading = new Map<string, Promise<void>>();

async function load(id: string) {
  const font = bundledFont(id);
  if (!font) return;
  const faces = fontFaceFiles(font).map(
    ({ weight, style, file }) =>
      new FontFace(font.family, `url("./${FONT_DIR}/${file}")`, {
        weight: String(weight),
        style,
      }),
  );
  for (const face of faces) document.fonts.add(face);
  try {
    await Promise.all(faces.map((face) => face.load()));
  } catch (error) {
    for (const face of faces) document.fonts.delete(face);
    throw error;
  }
}

export function loadFont(id: string) {
  let pending = loading.get(id);
  if (!pending) {
    pending = load(id).catch(() => {
      setTimeout(() => loading.delete(id), RETRY_AFTER_MS);
    });
    loading.set(id, pending);
  }
  return pending;
}

export function downloadIconFontOnFirstUse(onLoaded: () => void) {
  const face = new FontFace(
    ICON_FONT.family,
    `url("./${FONT_DIR}/${ICON_FONT.file}")`,
    { weight: "400 700", unicodeRange: ICON_UNICODE_RANGE },
  );
  document.fonts.add(face);
  face.loaded.then(onLoaded, () => {
    document.fonts.delete(face);
    setTimeout(() => downloadIconFontOnFirstUse(onLoaded), RETRY_AFTER_MS);
  });
}

export async function fontReadySoon(id: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      loadFont(id),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, WAIT_FOR_FONT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
