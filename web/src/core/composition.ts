export type CompositionCursor = {
  left: number;
  top: number;
  height: number;
  fontSize: number;
  bg: string;
  fg: string;
};

export type CompositionLayout =
  | { mode: "bar" }
  | {
      mode: "inline";
      left: number;
      top: number;
      maxWidth: number;
      minHeight: number;
      fontSize: number;
      bg: string;
      fg: string;
    };

export type CompositionLayoutInput = {
  touchScreen: boolean;
  cursor: CompositionCursor | null;
  wrapWidth: number;
  wrapHeight: number;
  bottomClearance: number;
};

export type CompositionInputUpdate = {
  inputType: string;
  data: string | null | undefined;
  fieldValue: string;
  sentinel: string;
};

const MIN_INLINE_WIDTH = 120;
const EDGE_PADDING = 8;
const MIN_INLINE_FONT_SIZE = 11;

function stripSentinel(value: string, sentinel: string): string {
  return value.startsWith(sentinel) ? value.slice(sentinel.length) : value;
}

export function computeCompositionLayout({
  touchScreen,
  cursor,
  wrapWidth,
  wrapHeight,
  bottomClearance,
}: CompositionLayoutInput): CompositionLayout {
  if (
    touchScreen ||
    cursor === null ||
    wrapWidth <= EDGE_PADDING * 2 ||
    wrapHeight <= 0
  ) {
    return { mode: "bar" };
  }
  const usableBottom = Math.max(0, wrapHeight - Math.max(0, bottomClearance));
  if (
    cursor.top < 0 ||
    cursor.top + cursor.height > usableBottom ||
    cursor.left < 0 ||
    cursor.left >= wrapWidth
  ) {
    return { mode: "bar" };
  }
  const minWidth = Math.min(
    MIN_INLINE_WIDTH,
    Math.max(1, wrapWidth - EDGE_PADDING * 2),
  );
  const maxLeft = Math.max(EDGE_PADDING, wrapWidth - minWidth - EDGE_PADDING);
  const left = Math.min(Math.max(EDGE_PADDING, cursor.left), maxLeft);
  const maxWidth = Math.max(minWidth, wrapWidth - left - EDGE_PADDING);
  return {
    mode: "inline",
    left,
    top: cursor.top,
    maxWidth,
    minHeight: Math.max(1, cursor.height),
    fontSize: Math.max(MIN_INLINE_FONT_SIZE, cursor.fontSize),
    bg: cursor.bg,
    fg: cursor.fg,
  };
}

export function extractCompositionFromInput({
  inputType,
  data,
  fieldValue,
  sentinel,
}: CompositionInputUpdate): string {
  if (inputType === "insertCompositionText" && typeof data === "string") {
    return data;
  }
  if (inputType === "deleteCompositionText") {
    return stripSentinel(fieldValue, sentinel);
  }
  if (typeof data === "string") {
    return data;
  }
  return stripSentinel(fieldValue, sentinel);
}
