import { dotStatusOf } from "../core/status-dot";
import { TOOL_META, type ToolId } from "../core/tool-icon";
import { h } from "../dom";
import type { ProgramStatus } from "../store";

const SVG_NS = "http://www.w3.org/2000/svg";

type SvgElementSpec = {
  tag: "path" | "circle" | "rect" | "polygon";
  attrs: Record<string, string>;
};

const el = (
  tag: SvgElementSpec["tag"],
  attrs: Record<string, string>,
): SvgElementSpec => ({ tag, attrs });

const strokePath = (d: string, width = "2"): SvgElementSpec =>
  el("path", {
    d,
    fill: "none",
    stroke: "currentColor",
    "stroke-width": width,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  });

const fillPath = (d: string, opacity?: string): SvgElementSpec =>
  el(
    "path",
    opacity
      ? { d, fill: "currentColor", opacity }
      : { d, fill: "currentColor" },
  );

const TOOL_SHAPES: Record<ToolId, readonly SvgElementSpec[]> = {
  claude: [
    strokePath("M12 3v18M4.5 7.5l15 9M19.5 7.5l-15 9", "2.1"),
    strokePath("M7.5 4.2l9 15.6M16.5 4.2l-9 15.6", "1.4"),
  ],
  antigravity: [
    strokePath("M5 18.5 12 4.5l7 14", "2"),
    strokePath("M8.2 13.5h7.6", "1.8"),
    el("circle", { cx: "12", cy: "17.5", r: "1.6", fill: "currentColor" }),
  ],
  codex: [
    el("polygon", {
      points: "12,3.5 19.4,7.8 19.4,16.2 12,20.5 4.6,16.2 4.6,7.8",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.8",
      "stroke-linejoin": "round",
    }),
    strokePath("M12 7.2v9.6M7.8 9.6l8.4 4.8M16.2 9.6l-8.4 4.8", "1.6"),
  ],
  gemini: [
    fillPath(
      "M12 3c1 5.2 3.8 8 9 9-5.2 1-8 3.8-9 9-1-5.2-3.8-8-9-9 5.2-1 8-3.8 9-9Z",
    ),
  ],
  opencode: [
    el("rect", {
      x: "4.5",
      y: "4.5",
      width: "15",
      height: "15",
      rx: "3.5",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.8",
    }),
    el("rect", {
      x: "9",
      y: "9",
      width: "6",
      height: "6",
      rx: "1.2",
      fill: "currentColor",
    }),
  ],
  copilot: [
    strokePath(
      "M4.5 13.5c0-3.8 3.2-6.5 7.5-6.5s7.5 2.7 7.5 6.5v2.2a2.3 2.3 0 0 1-2.3 2.3H6.8a2.3 2.3 0 0 1-2.3-2.3v-2.2Z",
      "1.8",
    ),
    strokePath("M9.5 13v2M14.5 13v2", "2.1"),
  ],
  cursor: [fillPath("M5.5 4.5 19 10.5l-6 2.2-2.2 6L5.5 4.5Z")],
  aider: [
    strokePath("M4.5 19.5 14 10", "2"),
    fillPath("M16.5 4l.9 2.4 2.4.9-2.4.9-.9 2.4-.9-2.4-2.4-.9 2.4-.9.9-2.4Z"),
  ],
  amp: [fillPath("M13.5 3 5.5 13.5h5.8L10 21l8.5-11H12.7L13.5 3Z")],
  vercel: [fillPath("M12 4.5 21 19.5H3Z")],
  cloudflare: [
    strokePath(
      "M7.5 17.5h10a3.5 3.5 0 0 0 .5-7A5 5 0 0 0 8.2 9a4 4 0 0 0-.7 8.5Z",
      "1.8",
    ),
  ],
  docker: [
    strokePath(
      "M3.5 13.5h15.2c1.4 0 2.3-.7 2.8-1.8-.8-.5-1.7-.6-2.5-.3-.3-1-1-1.6-1.8-1.9-.6.9-.7 1.9-.4 2.7H3.5c-.2 3.4 2.3 6.3 6.7 6.3 5 0 8.6-2.2 10.1-5",
      "1.7",
    ),
    el("rect", {
      x: "6",
      y: "9",
      width: "2.4",
      height: "2.4",
      fill: "currentColor",
    }),
    el("rect", {
      x: "9.5",
      y: "9",
      width: "2.4",
      height: "2.4",
      fill: "currentColor",
    }),
    el("rect", {
      x: "13",
      y: "9",
      width: "2.4",
      height: "2.4",
      fill: "currentColor",
    }),
    el("rect", {
      x: "9.5",
      y: "5.7",
      width: "2.4",
      height: "2.4",
      fill: "currentColor",
    }),
  ],
  git: [
    el("circle", {
      cx: "7",
      cy: "6.5",
      r: "2",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.8",
    }),
    el("circle", {
      cx: "7",
      cy: "17.5",
      r: "2",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.8",
    }),
    el("circle", {
      cx: "17",
      cy: "9.5",
      r: "2",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.8",
    }),
    strokePath("M7 8.5v7M9 17.5c4.5 0 8-2.2 8-6", "1.8"),
  ],
  vim: [
    fillPath("M4.5 6.5 9 4.2v15.6l-4.5-2.3V6.5Z", "0.75"),
    fillPath("M19.5 6.5 15 4.2v15.6l4.5-2.3V6.5Z", "0.75"),
    strokePath("M9 5.5 15 18.5", "2.4"),
  ],
  bun: [
    strokePath(
      "M4.5 14c0-4 3.4-7 7.5-7s7.5 3 7.5 7c0 3-3 4.8-7.5 4.8S4.5 17 4.5 14Z",
      "1.8",
    ),
    strokePath("M9.5 7.4c.5 1.2 1.4 1.8 2.5 1.8s2-.6 2.5-1.8", "1.6"),
    el("circle", { cx: "9.3", cy: "14", r: "1", fill: "currentColor" }),
    el("circle", { cx: "14.7", cy: "14", r: "1", fill: "currentColor" }),
  ],
  node: [
    el("polygon", {
      points: "12,3.5 19.4,7.8 19.4,16.2 12,20.5 4.6,16.2 4.6,7.8",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.8",
      "stroke-linejoin": "round",
    }),
    strokePath("M9.5 14.8V9.2l5 5.6V9.2", "1.8"),
  ],
  python: [
    strokePath(
      "M8.5 9V6.8A2.8 2.8 0 0 1 11.3 4h1.4a2.8 2.8 0 0 1 2.8 2.8V10a2 2 0 0 1-2 2h-3a2 2 0 0 0-2 2v3.2A2.8 2.8 0 0 0 11.3 20h1.4a2.8 2.8 0 0 0 2.8-2.8V15",
      "1.8",
    ),
    el("circle", { cx: "10.3", cy: "6.8", r: "0.9", fill: "currentColor" }),
    el("circle", { cx: "13.7", cy: "17.2", r: "0.9", fill: "currentColor" }),
  ],
  rust: [
    el("circle", {
      cx: "12",
      cy: "12",
      r: "6.2",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
    }),
    strokePath(
      "M12 3.2v2.4M12 18.4v2.4M3.2 12h2.4M18.4 12h2.4M5.8 5.8l1.7 1.7M16.5 16.5l1.7 1.7M18.2 5.8l-1.7 1.7M7.5 16.5l-1.7 1.7",
      "2",
    ),
    strokePath("M10 15V9h2.5a1.6 1.6 0 0 1 0 3.2H10m2.3 0 1.8 2.8", "1.6"),
  ],
  go: [
    strokePath("M3.5 9.5h4.5M2.5 12.5h4.5M4.5 15.5h3.5", "1.7"),
    strokePath("M14.5 12h4.2a3.2 3.2 0 1 1-1.2-3.5", "2"),
  ],
  zig: [
    fillPath("M5 6h14l-7.5 6H19L5 18h14l-14 0 7.5-6H5V6Z"),
    strokePath("M6 6.5h11.5L6.5 17.5H18", "2.2"),
  ],
  database: [
    el("path", {
      d: "M5.5 7c0-1.7 2.9-3 6.5-3s6.5 1.3 6.5 3-2.9 3-6.5 3-6.5-1.3-6.5-3Z",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.8",
    }),
    strokePath("M5.5 7v10c0 1.7 2.9 3 6.5 3s6.5-1.3 6.5-3V7", "1.8"),
    strokePath("M5.5 12c0 1.7 2.9 3 6.5 3s6.5-1.3 6.5-3", "1.8"),
  ],
  k8s: [
    el("circle", {
      cx: "12",
      cy: "12",
      r: "6.5",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.7",
    }),
    el("circle", { cx: "12", cy: "12", r: "2", fill: "currentColor" }),
    strokePath(
      "M12 3.5v6.5M12 14v6.5M4.6 7.8l5.6 3.2M13.8 13l5.6 3.2M19.4 7.8l-5.6 3.2M10.2 13l-5.6 3.2",
      "1.5",
    ),
  ],
  ssh: [
    el("circle", {
      cx: "12",
      cy: "12",
      r: "7.8",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.7",
    }),
    strokePath(
      "M4.6 12h14.8M12 4.2c2.5 2.4 2.5 13.2 0 15.6M12 4.2c-2.5 2.4-2.5 13.2 0 15.6",
      "1.6",
    ),
  ],
  "file-browser": [
    strokePath(
      "M3.5 7.5a2 2 0 0 1 2-2h4.2l2 2h6.8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-10Z",
      "1.8",
    ),
  ],
  "file-viewer": [
    strokePath(
      "M6.5 3.5h7.5l4.5 4.5v11a1.5 1.5 0 0 1-1.5 1.5h-10.5a1.5 1.5 0 0 1-1.5-1.5v-14a1.5 1.5 0 0 1 1.5-1.5Z",
      "1.8",
    ),
    strokePath("M14 3.5v4.5h4.5M9 12.5h6M9 16h4", "1.6"),
  ],
  "plugin-block": [
    strokePath("M12 3.5 19.5 7.8v8.4L12 20.5l-7.5-4.3V7.8L12 3.5Z", "1.8"),
    strokePath("M4.8 8 12 12.2 19.2 8M12 12.2v8.1", "1.6"),
  ],
  audio: [
    strokePath("M4.5 10v4M8.5 7v10M12.5 5v14M16.5 8.5v7M20 10.5v3", "1.9"),
  ],
  tunnel: [strokePath("M4.5 12h15M15.5 8l4 4-4 4M8.5 8l-4 4 4 4", "1.8")],
  shell: [strokePath("M6 8.5 10.5 12 6 15.5M12 15.5h6", "2")],
  process: [
    el("rect", {
      x: "3.5",
      y: "5",
      width: "17",
      height: "14",
      rx: "3",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.8",
    }),
    strokePath("M7.5 10 10.5 12.2 7.5 14.5M12 14.5h4", "1.7"),
  ],
};

const ICON_TEMPLATES = new Map<ToolId, SVGSVGElement>();

function buildToolIconTemplate(toolId: ToolId): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "tool-svg");
  svg.setAttribute("aria-hidden", "true");
  svg.style.setProperty("--tool-color", TOOL_META[toolId].color);
  for (const spec of TOOL_SHAPES[toolId]) {
    const node = document.createElementNS(SVG_NS, spec.tag);
    for (const [key, value] of Object.entries(spec.attrs))
      node.setAttribute(key, value);
    svg.append(node);
  }
  return svg;
}

export function toolIcon(toolId: ToolId): SVGSVGElement {
  let template = ICON_TEMPLATES.get(toolId);
  if (!template) {
    template = buildToolIconTemplate(toolId);
    ICON_TEMPLATES.set(toolId, template);
  }
  return template.cloneNode(true) as SVGSVGElement;
}

export function toolBadge(
  toolId: ToolId,
  status?: ProgramStatus | null,
  extraTitle?: string,
): HTMLElement {
  const dotStatus = dotStatusOf(status);
  const tooltip = [
    ...new Set(
      [TOOL_META[toolId].label, status?.status, status?.msg, extraTitle].filter(
        Boolean,
      ),
    ),
  ].join(" · ");
  return h(
    "span",
    { className: "tool-badge", "data-tool": toolId, title: tooltip },
    toolIcon(toolId),
    dotStatus &&
      h("span", {
        className: `tool-status dot dot-${dotStatus.status}`,
        "aria-hidden": "true",
      }),
  );
}
