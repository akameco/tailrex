import { openBlock, type OpenBlockPlacement } from "../actions";
import { app, rex, store } from "../app";
import {
  FS_BROWSER_FLAVOR,
  SHELL_FLAVOR,
  creatableTerminalFlavors,
  extractSimpleSchemaFields,
  supportsMultiHost,
  type CatalogFlavorEntry,
} from "../core/rex-capabilities";
import { detectTool } from "../core/tool-icon";
import { $, cx, h } from "../dom";
import { t } from "../i18n";
import { schemaDialog, optionRowClass } from "./schema-dialog";
import { toolIcon } from "./tool-icons";

let selectedPlacement: OpenBlockPlacement = "horizontal";
let selectedHost = "";
let targetSessionId: string | undefined;

const popover = () => $("#block-picker-popover");

function closePicker() {
  const el = popover();
  if (el.matches(":popover-open")) el.hidePopover();
}

const INSTANT_FLAVORS = new Set([SHELL_FLAVOR, FS_BROWSER_FLAVOR]);

async function chooseFlavor(entry: CatalogFlavorEntry) {
  closePicker();
  const flavorId = entry.flavor.flavor;
  const host = selectedHost || undefined;
  let options: Record<string, unknown> | undefined;
  if (!INSTANT_FLAVORS.has(flavorId)) {
    const fields = extractSimpleSchemaFields(entry.flavor.options_schema);
    if (fields.length > 0) {
      const values = await schemaDialog({
        title: entry.flavor.title,
        message: entry.flavor.description,
        fields,
        ok: t("開く", "Open"),
      });
      if (values === null) return;
      if (Object.keys(values).length > 0) options = values;
    }
  }
  await openBlock({
    flavor: flavorId,
    placement: selectedPlacement,
    options,
    host,
    sessionId: targetSessionId,
  });
}

export function renderBlockPicker(options: { sessionId?: string } = {}) {
  if ("sessionId" in options) targetSessionId = options.sessionId;
  const body = $("#block-picker-body");
  const hasActivePane = Boolean(
    app.current &&
    (!targetSessionId || app.current.sessionId === targetSessionId),
  );
  if (!hasActivePane) selectedPlacement = "window";

  const placements: {
    id: OpenBlockPlacement;
    label: string;
    disabled?: boolean;
  }[] = [
    {
      id: "horizontal",
      label: t("右に分割", "Split right"),
      disabled: !hasActivePane,
    },
    {
      id: "vertical",
      label: t("下に分割", "Split down"),
      disabled: !hasActivePane,
    },
    { id: "window", label: t("新しいタブ", "New tab") },
  ];

  const placementRow = h(
    "div",
    { className: "block-picker-placements", role: "group" },
    ...placements.map((item) =>
      h(
        "button",
        {
          type: "button",
          className: cx(
            "block-picker-seg",
            selectedPlacement === item.id && "is-selected",
          ),
          disabled: Boolean(item.disabled),
          "aria-pressed": String(selectedPlacement === item.id),
          onclick: () => {
            selectedPlacement = item.id;
            renderBlockPicker();
          },
        },
        item.label,
      ),
    ),
  );

  const hostRow = supportsMultiHost(rex.negotiatedApiRevision, store.hosts)
    ? h(
        "label",
        { className: "block-picker-host" },
        h("span", {}, t("実行先", "Host")),
        h(
          "select",
          {
            className: "setting-select",
            onchange: (e: Event) => {
              selectedHost = (e.currentTarget as HTMLSelectElement).value;
            },
          },
          h(
            "option",
            { value: "", selected: selectedHost === "" },
            t("この Mac", "This Mac"),
          ),
          ...store.hosts.map((host) =>
            h(
              "option",
              {
                value: host.id ?? host.label,
                selected: selectedHost === (host.id ?? host.label),
              },
              host.label,
            ),
          ),
        ),
      )
    : null;

  const flavors = creatableTerminalFlavors(store.catalog);
  const flavorList = h(
    "div",
    { className: "block-sheet-list" },
    ...(flavors.length > 0
      ? flavors.map((entry) => {
          const unavailable =
            entry.creator.availability?.state === "unavailable";
          const toolId = detectTool({
            creatorName: entry.creator.name,
            flavor: entry.flavor.flavor,
          });
          return h(
            "button",
            {
              type: "button",
              className: optionRowClass(unavailable),
              disabled: unavailable,
              onclick: () => void chooseFlavor(entry),
            },
            h("span", { className: "block-sheet-icon" }, toolIcon(toolId)),
            h(
              "span",
              { className: "block-sheet-meta" },
              h(
                "span",
                { className: "block-sheet-title" },
                entry.flavor.title,
                unavailable &&
                  h(
                    "span",
                    { className: "block-sheet-badge" },
                    entry.creator.availability?.reason ??
                      t("利用不可", "Unavailable"),
                  ),
              ),
              entry.flavor.description &&
                h(
                  "span",
                  { className: "block-sheet-desc" },
                  entry.flavor.description,
                ),
            ),
          );
        })
      : [
          h(
            "div",
            { className: "snippets-empty" },
            t("利用できるブロックがありません", "No blocks available"),
          ),
        ]),
  );

  body.replaceChildren(placementRow, ...(hostRow ? [hostRow] : []), flavorList);
}

export function openBlockPicker(
  anchor: HTMLElement,
  options: { sessionId?: string } = {},
) {
  targetSessionId = options.sessionId;
  if (!options.sessionId && app.current) selectedPlacement = "horizontal";
  else if (options.sessionId && app.current?.sessionId !== options.sessionId)
    selectedPlacement = "window";
  renderBlockPicker(options);
  const el = popover();
  if (el.matches(":popover-open")) el.hidePopover();
  el.showPopover({ source: anchor });
}
