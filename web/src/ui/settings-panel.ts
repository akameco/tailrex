import { BUNDLED_FONTS, DEVICE_FONT, fontFamilyFor } from "../core/fonts";
import { $, h } from "../dom";
import {
  languageSetting,
  setLanguageSetting,
  t,
  type LanguageSetting,
} from "../i18n";
import { applyFont, paneManager } from "../navigation";
import { FONT_SIZE_RANGE, saveSettings, settings } from "../settings";
import { isNarrowScreen, onViewportChange } from "./layout";
import { toast } from "./overlay";
import { setUpSheetDismiss } from "./sheet-dismiss";
import { positionDockPopover } from "./topbar";

const POPOVER_WIDTH_PX = 340;

const checkbox = (selector: string) => $<HTMLInputElement>(selector);
const button = (selector: string) => $<HTMLButtonElement>(selector);
const fontSelect = () => $<HTMLSelectElement>("#font-select");

function renderFontSettings() {
  $("#font-size").textContent = `${settings.fontSize}px`;
  button("#font-dec").disabled = settings.fontSize <= FONT_SIZE_RANGE.min;
  button("#font-inc").disabled = settings.fontSize >= FONT_SIZE_RANGE.max;
  fontSelect().value = settings.font;
  const preview = $("#font-preview").style;
  preview.fontSize = `${settings.fontSize}px`;
  preview.fontFamily = fontFamilyFor(settings.font);
}

export function renderSettings() {
  renderFontSettings();
  checkbox("#fit").checked = settings.fit;
  checkbox("#yield-mac").checked = settings.yieldToMac;
  $("#yield-mac-row").inert = !settings.fit;
  $("#yield-mac-hint").inert = !settings.fit;
  checkbox("#reflow").checked = settings.reflow;
  $("#reflow-btn").hidden = !settings.reflow;
  checkbox("#follow-focus").checked = settings.followFocus;
  $<HTMLSelectElement>("#lang-select").value = languageSetting();
}

function update(change: () => void) {
  change();
  saveSettings();
  renderSettings();
}

function setFontSize(px: number) {
  update(() => {
    settings.fontSize = Math.min(
      FONT_SIZE_RANGE.max,
      Math.max(FONT_SIZE_RANGE.min, px),
    );
    paneManager.setFontSize(settings.fontSize);
  });
}

function setUpFontSelect() {
  const select = fontSelect();
  select.replaceChildren(
    ...BUNDLED_FONTS.map((font) =>
      h("option", { value: font.id }, font.family),
    ),
    h("option", { value: DEVICE_FONT }, t("端末のフォント", "Device font")),
  );
  select.addEventListener("change", () => {
    update(() => {
      settings.font = select.value;
    });
    void applyFont(settings.font);
  });
}

function setReflow(on: boolean) {
  settings.reflow = on;
  paneManager.setReflow(on);
}

function stopReflow() {
  update(() => setReflow(false));
  toast(t("通常の表示に戻しました", "Back to the normal view"));
}

function onToggle(selector: string, apply: (checked: boolean) => void) {
  checkbox(selector).addEventListener("change", (e) =>
    update(() => apply((e.currentTarget as HTMLInputElement).checked)),
  );
}

function setUpSettingsPopover() {
  const trigger = $("#open-settings");
  const popover = $("#settings-popover");
  const position = () => {
    if (isNarrowScreen()) {
      popover.removeAttribute("style");
      return;
    }
    positionDockPopover(
      popover,
      trigger,
      "left",
      POPOVER_WIDTH_PX,
      document.documentElement,
    );
  };
  setUpSheetDismiss({
    popover,
    sheet: $(".settings-sheet"),
    scroller: $(".settings-list"),
    isEnabled: isNarrowScreen,
  });
  popover.addEventListener("beforetoggle", (e) => {
    if ((e as ToggleEvent).newState === "open") position();
  });
  popover.addEventListener("toggle", (e) => {
    const isOpen = (e as ToggleEvent).newState === "open";
    trigger.setAttribute("aria-expanded", String(isOpen));
  });
  onViewportChange(() => {
    if (popover.matches(":popover-open")) position();
  });
}

function preferNativeSwitches() {
  document.documentElement.toggleAttribute(
    "data-native-switch",
    "switch" in HTMLInputElement.prototype,
  );
}

export function setUpSettings() {
  preferNativeSwitches();
  setUpSettingsPopover();
  setUpFontSelect();
  $("#reflow-btn").addEventListener("click", stopReflow);
  $("#font-dec").addEventListener("click", () =>
    setFontSize(settings.fontSize - 1),
  );
  $("#font-inc").addEventListener("click", () =>
    setFontSize(settings.fontSize + 1),
  );
  onToggle("#fit", (checked) => {
    settings.fit = checked;
    paneManager.setFit(checked);
  });
  onToggle("#yield-mac", (checked) => {
    settings.yieldToMac = checked;
    if (!checked) paneManager.resumeFit();
  });
  onToggle("#reflow", setReflow);
  onToggle("#follow-focus", (checked) => {
    settings.followFocus = checked;
  });
  $<HTMLSelectElement>("#lang-select").addEventListener("change", (e) => {
    setLanguageSetting(
      (e.currentTarget as HTMLSelectElement).value as LanguageSetting,
    );
    location.reload();
  });
}
