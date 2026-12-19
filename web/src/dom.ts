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
