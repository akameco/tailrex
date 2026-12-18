import { fontFamilyFor } from "../core/fonts";
import { $, h } from "../dom";
import { fontReadySoon } from "../fonts";
import { loadLastFrame } from "../last-frame";
import { Renderer } from "../renderer";
import { settings } from "../settings";

let layer: HTMLElement | null = null;
let dropped = false;

const rgbCss = (rgb: number) => `rgb(${(rgb >> 16) & 0xff} ${(rgb >> 8) & 0xff} ${rgb & 0xff})`;

export async function showBootPreview(blockId: string) {
  const [frame] = await Promise.all([loadLastFrame(blockId).catch(() => null), fontReadySoon(settings.font)]);
  if (!frame || dropped) return;
  const canvas = h("canvas", { className: "term-canvas" });
  layer = h("div", { className: "term-pane-content boot-preview" }, canvas);
  layer.style.backgroundColor = rgbCss(frame.bg);
  $("#term-box").append(layer);
  const renderer = new Renderer(canvas, settings.fontSize, fontFamilyFor(settings.font));
  renderer.hideCursor = true;
  renderer.draw(frame, layer.clientWidth);
}

export function dropBootPreview() {
  dropped = true;
  layer?.remove();
  layer = null;
}
