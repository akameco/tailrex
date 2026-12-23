import { cx, h } from "../dom";
import type { SimpleSchemaField } from "../core/rex-capabilities";
import { t } from "../i18n";

const CANCELLED = "";
const CONFIRMED = "ok";

export function schemaDialog(options: {
  title: string;
  message?: string;
  fields: readonly SimpleSchemaField[];
  ok?: string;
}): Promise<Record<string, unknown> | null> {
  const root = document.querySelector<HTMLDialogElement>("#dialog");
  if (!root) return Promise.resolve(null);
  const controls = new Map<
    string,
    { field: SimpleSchemaField; el: HTMLInputElement | HTMLSelectElement }
  >();

  const rows = options.fields.map((field) => {
    let control: HTMLInputElement | HTMLSelectElement;
    if (field.kind === "boolean") {
      const input = h("input", {
        type: "checkbox",
        className: "switch",
        role: "switch",
        checked: Boolean(field.defaultValue),
      });
      control = input;
      controls.set(field.name, { field, el: control });
      return h(
        "label",
        { className: "schema-field schema-field-bool" },
        h(
          "span",
          { className: "schema-field-label" },
          h("span", {}, field.name),
          field.description &&
            h("small", { className: "schema-field-desc" }, field.description),
        ),
        input,
      );
    }
    if (field.kind === "enum" && field.enumValues) {
      const select = h(
        "select",
        { className: "field", required: field.required },
        ...(!field.required ? [h("option", { value: "" }, "—")] : []),
        ...field.enumValues.map((value) =>
          h(
            "option",
            {
              value,
              selected: field.defaultValue === value,
            },
            value,
          ),
        ),
      );
      control = select;
    } else {
      const input = h("input", {
        className: "field",
        type:
          field.kind === "number" || field.kind === "integer"
            ? "number"
            : "text",
        step: field.kind === "integer" ? "1" : "any",
        required: field.required,
        value:
          field.defaultValue !== undefined ? String(field.defaultValue) : "",
        placeholder: field.required ? t("必須", "Required") : "",
        autocomplete: "off",
      });
      control = input;
    }
    controls.set(field.name, { field, el: control });
    return h(
      "label",
      { className: "schema-field" },
      h(
        "span",
        { className: "schema-field-name" },
        field.name,
        field.required && h("span", { className: "schema-field-req" }, " *"),
      ),
      field.description &&
        h("small", { className: "schema-field-desc" }, field.description),
      control,
    );
  });

  const { promise, resolve } = Promise.withResolvers<Record<
    string,
    unknown
  > | null>();

  if (root.open) root.close();
  root.replaceChildren(
    h(
      "form",
      { method: "dialog", className: "dialog-card schema-dialog-card" },
      h("h2", {}, options.title),
      options.message ? h("p", {}, options.message) : null,
      h("div", { className: "schema-fields" }, ...rows),
      h(
        "div",
        { className: "dialog-actions" },
        h(
          "button",
          {
            type: "submit",
            formnovalidate: true,
            value: CANCELLED,
            className: "btn",
          },
          t("キャンセル", "Cancel"),
        ),
        h(
          "button",
          { type: "submit", value: CONFIRMED, className: "btn btn-primary" },
          options.ok ?? t("実行", "Run"),
        ),
      ),
    ),
  );
  root.returnValue = CANCELLED;
  root.addEventListener(
    "close",
    () => {
      if (root.returnValue !== CONFIRMED) {
        resolve(null);
        return;
      }
      const values: Record<string, unknown> = {};
      for (const [name, { field, el }] of controls) {
        if (field.kind === "boolean") {
          values[name] = (el as HTMLInputElement).checked;
          continue;
        }
        const raw = el.value.trim();
        if (!raw) continue;
        if (field.kind === "integer") {
          const parsed = Number.parseInt(raw, 10);
          if (Number.isFinite(parsed)) values[name] = parsed;
        } else if (field.kind === "number") {
          const parsed = Number.parseFloat(raw);
          if (Number.isFinite(parsed)) values[name] = parsed;
        } else {
          values[name] = raw;
        }
      }
      resolve(values);
    },
    { once: true },
  );
  root.showModal();
  const firstInput = root.querySelector<HTMLElement>("input, select");
  firstInput?.focus();
  return promise;
}

export function optionRowClass(disabled: boolean): string {
  return cx("block-sheet-item", disabled && "is-disabled");
}
