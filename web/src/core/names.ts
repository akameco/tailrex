import { orderedBlocks, type WindowView } from "./model";

const GENERATED_WINDOW_LABEL = /^Window [0-9a-f]{8}$/;

export type TitleOf = (blockId: string) => string | undefined;

export const isGeneratedWindowLabel = (label: string | undefined): boolean =>
  !label || GENERATED_WINDOW_LABEL.test(label);

export const blockName = (
  titleOf: TitleOf,
  blockId: string,
  fallback = "shell",
) => titleOf(blockId) || fallback;

export function windowName(
  window: WindowView,
  fallback: string,
  titleOf: TitleOf,
) {
  if (window.label && !isGeneratedWindowLabel(window.label))
    return window.label;
  const blocks = orderedBlocks(window);
  const shown =
    blocks.find((b) => b.block_id === window.focused_block_id) ?? blocks[0];
  return shown ? blockName(titleOf, shown.block_id, fallback) : fallback;
}
