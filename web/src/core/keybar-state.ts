export type KeybarInputState = {
  imeFocused: boolean;
  composing: boolean;
  keyboardOpen: boolean;
  touchScreen: boolean;
};

export type KeyboardSighting = { width: number } | null;

// Android は戻る操作でキーボードを閉じても入力欄のフォーカスを残し、次のタップでキーボードを出し直す。
export function keyboardWasDismissed(
  seenOpen: KeyboardSighting,
  now: {
    imeFocused: boolean;
    keyboardOpen: boolean;
    touchScreen: boolean;
    width: number;
  },
): boolean {
  return (
    now.touchScreen &&
    now.imeFocused &&
    !now.keyboardOpen &&
    seenOpen?.width === now.width
  );
}

export function isKeybarExpanded({
  imeFocused,
  composing,
  keyboardOpen,
  touchScreen,
}: KeybarInputState): boolean {
  if (composing) return true;
  if (!imeFocused) return false;
  return touchScreen ? keyboardOpen : true;
}
