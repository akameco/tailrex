export type KeybarInputState = {
  imeFocused: boolean;
  composing: boolean;
  keyboardOpen: boolean;
  touchScreen: boolean;
};

export function isKeybarExpanded({ imeFocused, composing, keyboardOpen, touchScreen }: KeybarInputState): boolean {
  if (composing) return true;
  if (!imeFocused) return false;
  return touchScreen ? keyboardOpen : true;
}
