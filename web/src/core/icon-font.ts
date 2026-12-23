export const ICON_FONT = {
  family: "Symbols Nerd Font",
  file: "symbols-nerd-font-3.5.1.woff2",
  licenseFile: "symbols-nerd-font-LICENSE.txt",
} as const;

const ICON_RANGES = [
  [0x23fb, 0x23fe],
  [0x2b58, 0x2b58],
  [0xe000, 0xf8ff],
  [0xf0000, 0xffffd],
] as const;

export const ICON_UNICODE_RANGE = ICON_RANGES.map(
  ([first, last]) => `U+${first.toString(16)}-${last.toString(16)}`,
).join(", ");

export const isIcon = (codePoint: number) =>
  ICON_RANGES.some(([first, last]) => codePoint >= first && codePoint <= last);

export function placeIcon(
  iconWidth: number,
  cellWidth: number,
  nextCellIsBlank: boolean,
) {
  const room = nextCellIsBlank ? cellWidth * 2 : cellWidth;
  const scale = Math.min(1, room / iconWidth);
  return { scale, offset: Math.max(0, (cellWidth - iconWidth * scale) / 2) };
}
