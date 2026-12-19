type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;

export const $ = <T extends HTMLElement = HTMLElement>(selector: string) =>
  document.querySelector<T>(selector)!;

export const cx = (...names: (string | false | null | undefined)[]) =>
  names.filter(Boolean).join(" ");

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (name.startsWith("on"))
      el.addEventListener(name.slice(2).toLowerCase(), value as EventListener);
    else
      el.setAttribute(
        name === "className" ? "class" : name,
        value === true ? "" : String(value),
      );
  }
  el.append(
    ...children.filter(
      (child): child is Node | string => child != null && child !== false,
    ),
  );
  return el;
}

export const nextFrame = () =>
  new Promise((resolve) => requestAnimationFrame(resolve));

export function tryCapturePointer(el: Element, pointerId: number): boolean {
  try {
    el.setPointerCapture(pointerId);
    return true;
  } catch {
    return false;
  }
}

export function tryReleasePointer(el: Element, pointerId: number): boolean {
  try {
    if (!el.hasPointerCapture(pointerId)) return false;
    el.releasePointerCapture(pointerId);
    return true;
  } catch {
    return false;
  }
}

export function tryVibrate(ms: number): boolean {
  try {
    return navigator.vibrate?.(ms) ?? false;
  } catch {
    return false;
  }
}
