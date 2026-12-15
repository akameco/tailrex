import { lang, localizeDocument, t } from "./i18n";
import { InputController, type InputSink, type KeySpec } from "./input";
import { RexControl } from "./rex";
import { Store, orderedBlocks, windowBlocks, worstStatus, type ProgramStatus, type SessionEntry, type WindowView } from "./store";
import { TerminalView } from "./terminal-view";
import { loadVtModule, orderSelection, wordAt, type Point, type Selection } from "./vt";

localizeDocument();

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const h = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, any> = {}, ...kids: (Node | string | null | false)[]) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "class") el.className = v;
    else if (k === "dataset") Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const kid of kids) if (kid !== null && kid !== false) el.append(kid);
  return el;
};

const wsBase = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`;
const SHELL = "com.superlogical.terminal.shell";

// ---------------------------------------------------------------------------
// Settings

const settings = {
  fontSize: Number(localStorage.getItem("rex-web.fontSize") ?? (matchMedia("(max-width: 700px)").matches ? 12 : 14)),
  fit: localStorage.getItem("rex-web.fit") !== "0",
  followFocus: localStorage.getItem("rex-web.followFocus") !== "0",
  reflow: localStorage.getItem("rex-web.reflow") === "1",
  yieldToMac: localStorage.getItem("rex-web.yieldToMac") !== "0",
};
function saveSettings() {
  localStorage.setItem("rex-web.fontSize", String(settings.fontSize));
  localStorage.setItem("rex-web.fit", settings.fit ? "1" : "0");
  localStorage.setItem("rex-web.followFocus", settings.followFocus ? "1" : "0");
  localStorage.setItem("rex-web.reflow", settings.reflow ? "1" : "0");
  localStorage.setItem("rex-web.yieldToMac", settings.yieldToMac ? "1" : "0");
}

// ---------------------------------------------------------------------------
// State

const rex = new RexControl(`${wsBase}/api/control`, { name: "rex-web", version: "0.1.0", platform: "web" });
const store = new Store(rex);
const modulePromise = loadVtModule(() => fetch("./rexvt.wasm").then((r) => r.arrayBuffer()));

type Current = { sessionId: string; windowId: string; blockId: string };
let current: Current | null = null;
let view: TerminalView | null = null;
const expanded = new Set<string>(JSON.parse(localStorage.getItem("rex-web.expanded") ?? "[]"));
let termStatus = "";

// Opened from a notification: start on the pane it is about.
{
  const q = new URLSearchParams(location.search);
  const sid = q.get("s");
  if (sid) {
    localStorage.setItem("rex-web.current", JSON.stringify({ sessionId: sid, windowId: q.get("w") ?? "", blockId: q.get("b") ?? "" }));
    history.replaceState(null, "", location.pathname);
  }
}

function saveCurrent() {
  if (current) localStorage.setItem("rex-web.current", JSON.stringify(current));
  localStorage.setItem("rex-web.expanded", JSON.stringify([...expanded]));
}

// ---------------------------------------------------------------------------
// Input: one queue, so text and keys reach the terminal in the order typed.

type Item = { kind: "text"; s: string } | { kind: "key"; k: KeySpec } | { kind: "paste"; s: string };
const queue: Item[] = [];
let draining = false;

async function drain() {
  if (draining) return;
  draining = true;
  try {
    while (queue.length) {
      const item = queue.shift()!;
      const target = current;
      if (!target) continue;
      if (item.kind === "text") {
        // Join text typed while the last request was on its way.
        let s = item.s;
        while (queue[0]?.kind === "text") s += (queue.shift() as { s: string }).s;
        await rex
          .call("block.method", { session_id: target.sessionId, block_id: target.blockId, method: "write", args: { data: s } })
          .catch(() => {});
      } else if (item.kind === "key") {
        await rex
          .call("client.key", {
            session_id: target.sessionId,
            block_id: target.blockId,
            key: { ...item.k, consumed_mods: "", composing: false, action: "press" },
          })
          .catch(() => {});
      } else {
        await rex
          .call("block.event", { session_id: target.sessionId, block_id: target.blockId, event: { type: "paste", payload: { text: item.s } } })
          .catch(() => {});
      }
    }
  } finally {
    draining = false;
  }
}

function enqueue(item: Item) {
  if (!current) return;
  if (view?.selection) clearSelection();
  if (view && !view.atBottom) view.scrollToBottom();
  queue.push(item);
  drain();
}

const sink: InputSink = {
  text: (s) => enqueue({ kind: "text", s }),
  key: (k) => enqueue({ kind: "key", k }),
  paste: (s) => enqueue({ kind: "paste", s }),
};

const ime = $<HTMLTextAreaElement>("#ime");
const input = new InputController(ime, sink);
input.onModsChange = () => renderKeybar();
input.onComposition = (text) => {
  const el = $("#composition");
  el.textContent = text ?? "";
  el.hidden = !text;
};
ime.addEventListener("focus", () => view && (view.focused = true));
ime.addEventListener("blur", () => view && (view.focused = false));

// ---------------------------------------------------------------------------
// Opening terminals

async function select(sessionId: string, windowId?: string, blockId?: string, opts: { focusServer?: boolean } = {}) {
  const s = store.session(sessionId);
  const v = s?.view;
  if (!s || !v) return;
  const w = v.windows.find((w) => w.window_id === windowId) ?? v.windows.find((w) => w.window_id === v.active_window_id) ?? v.windows[0];
  if (!w) {
    current = null;
    showTerminal();
    render();
    return;
  }
  const blocks = orderedBlocks(w);
  const b = blocks.find((b) => b.block_id === blockId) ?? blocks.find((b) => b.block_id === w.focused_block_id) ?? blocks[0];
  if (!b) return;
  const changed = !current || current.blockId !== b.block_id;
  current = { sessionId, windowId: w.window_id, blockId: b.block_id };
  saveCurrent();
  if (changed) showTerminal();
  if (opts.focusServer && settings.followFocus) {
    rex.call("session.focus_block", { session_id: sessionId, block_id: b.block_id }).catch(() => {});
  }
  closeSidebarOnMobile();
  render();
}

async function showTerminal() {
  if (view?.selection) clearSelection();
  view?.dispose();
  view = null;
  const box = $("#term-box");
  if (!current) {
    box.replaceChildren(h("div", { class: "empty" }, t("セッションを選んでください", "Choose a session")));
    return;
  }
  const module = await modulePromise;
  const c = current;
  if (current !== c) return;
  view = new TerminalView({
    rex,
    sessionId: c.sessionId,
    blockId: c.blockId,
    container: box,
    module,
    dataUrl: `${wsBase}/api/data`,
    fontSize: settings.fontSize,
    fit: settings.fit,
    onStatus: (s) => {
      termStatus = s;
      renderStatus();
    },
    onExit: () => {},
  });
  view.setReflow(settings.reflow);
  if (macInUse) view.pauseFit();
  view.focused = document.activeElement === ime;
}

// Keep the selection valid as sessions, windows, and blocks come and go.
function reconcile() {
  if (!current) {
    const saved = JSON.parse(localStorage.getItem("rex-web.current") ?? "null") as Current | null;
    const s = (saved && store.session(saved.sessionId)) || store.sessions[0];
    if (s?.view) select(s.session_id, saved?.windowId, saved?.blockId);
    return;
  }
  const s = store.session(current.sessionId);
  if (!s) {
    current = null;
    const next = store.sessions.find((x) => x.view);
    if (next) select(next.session_id);
    else showTerminal();
    return;
  }
  if (!s.view) return;
  const w = s.view.windows.find((w) => w.window_id === current!.windowId);
  if (!w) return select(s.session_id);
  if (!windowBlocks(w).some((b) => b.block_id === current!.blockId)) select(s.session_id, w.window_id);
}

// ---------------------------------------------------------------------------
// Dialogs (in-page, so nothing blocks the event loop)

function dialog(opts: { title: string; message?: string; value?: string; ok?: string; danger?: boolean }): Promise<string | null> {
  return new Promise((resolve) => {
    const root = $("#dialog");
    const field = opts.value !== undefined ? (h("input", { class: "field", value: opts.value }) as HTMLInputElement) : null;
    const done = (v: string | null) => {
      root.hidden = true;
      root.replaceChildren();
      resolve(v);
    };
    const form = h(
      "form",
      { class: "dialog-card", onsubmit: (e: Event) => (e.preventDefault(), done(field ? field.value : "ok")) },
      h("h2", {}, opts.title),
      opts.message ? h("p", {}, opts.message) : null,
      field,
      h(
        "div",
        { class: "dialog-actions" },
        h("button", { type: "button", class: "btn", onclick: () => done(null) }, t("キャンセル", "Cancel")),
        h("button", { type: "submit", class: `btn ${opts.danger ? "btn-danger" : "btn-primary"}` }, opts.ok ?? "OK"),
      ),
    );
    root.replaceChildren(h("div", { class: "dialog-scrim", onclick: () => done(null) }), form);
    root.hidden = false;
    if (field) {
      field.focus();
      field.select();
    }
  });
}

type MenuItem = { label: string; run: () => void; danger?: boolean } | null;

function menu(anchor: HTMLElement, items: MenuItem[]) {
  const root = $("#menu");
  const r = anchor.getBoundingClientRect();
  const close = () => {
    root.hidden = true;
    root.replaceChildren();
  };
  const list = h(
    "div",
    { class: "menu-card", role: "menu" },
    ...items.map((it) =>
      it
        ? h("button", { class: `menu-item${it.danger ? " danger" : ""}`, role: "menuitem", onclick: () => (close(), it.run()) }, it.label)
        : h("div", { class: "menu-sep" }),
    ),
  );
  root.replaceChildren(h("div", { class: "menu-scrim", onclick: close }), list);
  root.hidden = false;
  const top = Math.min(r.bottom + 4, innerHeight - list.offsetHeight - 8);
  const left = Math.min(Math.max(8, r.right - list.offsetWidth), innerWidth - list.offsetWidth - 8);
  list.style.top = `${Math.max(8, top)}px`;
  list.style.left = `${left}px`;
}

async function run(label: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (e: any) {
    toast(t(`${label}に失敗しました: ${e?.message ?? e}`, `${label} failed: ${e?.message ?? e}`));
  }
}

function toast(msg: string) {
  const el = $("#toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout((el as any)._t);
  (el as any)._t = setTimeout(() => (el.hidden = true), 4000);
}

// ---------------------------------------------------------------------------
// Session and window actions

async function newSession() {
  const label = await dialog({ title: t("新しいセッション", "New session"), value: "", ok: t("作成", "Create") });
  if (label === null) return;
  await run(t("セッションの作成", "Creating the session"), async () => {
    const payload: any = { initial_windows: [{ layout: { block: { flavor: SHELL } } }] };
    if (label.trim()) payload.label = label.trim();
    const res = await rex.call("session.create", payload);
    expanded.add(res.session_id);
    await store.load();
    select(res.session_id, undefined, undefined, { focusServer: false });
  });
}

async function renameSession(s: SessionEntry) {
  const label = await dialog({ title: t("セッションの名前を変更", "Rename session"), value: s.label, ok: t("変更", "Rename") });
  if (label === null || !label.trim()) return;
  await run(t("名前の変更", "Renaming"), () => rex.call("session.set_label", { session_id: s.session_id, label: label.trim() }));
}

async function closeSession(s: SessionEntry) {
  const ok = await dialog({
    title: t(`「${s.label}」を閉じますか？`, `Close “${s.label}”?`),
    message: t("セッションの中のプログラムはすべて終了します。", "Every program in the session will be ended."),
    ok: t("閉じる", "Close"),
    danger: true,
  });
  if (!ok) return;
  await run(t("セッションを閉じる", "Closing the session"), () => rex.call("session.destroy", { session_id: s.session_id }));
}

async function moveSession(s: SessionEntry, dir: -1 | 1) {
  const i = store.sessions.findIndex((x) => x.session_id === s.session_id);
  const j = i + dir;
  if (j < 0 || j >= store.sessions.length) return;
  // Moving down puts it before the session after its new neighbour.
  const before = dir === -1 ? store.sessions[j] : store.sessions[j + 1];
  const payload: any = { session_id: s.session_id };
  if (before) payload.before_session_id = before.session_id;
  await run(t("並べ替え", "Reordering"), () => rex.call("session.move", payload));
}

async function newWindow(s: SessionEntry) {
  await run(t("タブの作成", "Creating the tab"), async () => {
    const res = await rex.call("session.new_window", { session_id: s.session_id, layout: { block: { flavor: SHELL } } });
    await store.refreshSession(s.session_id);
    expanded.add(s.session_id);
    select(s.session_id, res.window_id, undefined, { focusServer: true });
  });
}

async function renameWindow(s: SessionEntry, w: WindowView) {
  const label = await dialog({ title: t("タブの名前を変更", "Rename tab"), value: w.label ?? "", ok: t("変更", "Rename") });
  if (label === null || !label.trim()) return;
  await run(t("名前の変更", "Renaming"), () =>
    rex.call("session.set_window_label", { session_id: s.session_id, window_id: w.window_id, label: label.trim() }),
  );
}

async function closeWindow(s: SessionEntry, w: WindowView) {
  const ok = await dialog({ title: t(`タブ「${w.label ?? ""}」を閉じますか？`, `Close tab “${w.label ?? ""}”?`), message: t("タブの中のプログラムは終了します。", "The programs in the tab will be ended."), ok: t("閉じる", "Close"), danger: true });
  if (!ok) return;
  await run(t("タブを閉じる", "Closing the tab"), () => rex.call("session.close_window", { session_id: s.session_id, window_id: w.window_id }));
}

async function splitPane(direction: "horizontal" | "vertical") {
  const c = current;
  if (!c) return;
  await run(t("ペインの分割", "Splitting the pane"), async () => {
    const res = await rex.call("session.new_split", {
      session_id: c.sessionId,
      anchor_id: c.blockId,
      direction,
      side: "after",
      layout: { block: { flavor: SHELL } },
      focus: true,
    });
    await store.refreshSession(c.sessionId);
    const newBlock = res.block_ids?.[0] ?? res.block_id;
    select(c.sessionId, c.windowId, newBlock);
  });
}

async function closePane() {
  const c = current;
  if (!c) return;
  const ok = await dialog({ title: t("このペインを閉じますか？", "Close this pane?"), message: t("ペインのプログラムは終了します。", "The pane's program will be ended."), ok: t("閉じる", "Close"), danger: true });
  if (!ok) return;
  await run(t("ペインを閉じる", "Closing the pane"), () => rex.call("block.close", { session_id: c.sessionId, block_id: c.blockId }));
}

// ---------------------------------------------------------------------------
// Rendering

function statusDot(st: ProgramStatus | null) {
  if (!st) return h("span", { class: "dot" });
  const title = [st.app, st.status, st.msg].filter(Boolean).join(" · ");
  return h("span", { class: `dot dot-${st.status}`, title });
}

const KIND_LABEL: Record<string, string> = { permission: t("許可待ち", "Needs permission"), question: t("質問", "Question"), auth: t("認証待ち", "Needs sign-in") };

// The status worth reading among some panes, as a line under the row:
// blocked (with what it waits for), error, or done.
function statusLine(s: SessionEntry, panes: { w: WindowView; b: { block_id: string } }[]) {
  let best: { st: ProgramStatus; w: WindowView; blockId: string } | null = null;
  const rank: Record<string, number> = { blocked: 3, error: 2, done: 1 };
  const working = panes.some(({ b }) => store.status.get(b.block_id)?.status === "working");
  for (const { w, b } of panes) {
    const st = store.status.get(b.block_id);
    if (!st || !rank[st.status]) continue;
    // "Done" is news only for a while, and not while something else works.
    if (st.status === "done" && (working || Date.now() - Date.parse(st.updatedAt ?? "") > 60 * 60_000)) continue;
    if (!best || rank[st.status]! > rank[best.st.status]!) best = { st, w, blockId: b.block_id };
  }
  if (!best) return null;
  const { st } = best;
  const head = st.status === "blocked" ? (KIND_LABEL[st.kind ?? ""] ?? t("入力待ち", "Waiting")) : st.status === "error" ? t("エラー", "Error") : t("完了", "Done");
  const text = st.msg ? `${head}: ${st.msg}` : head;
  const target = best;
  return h(
    "button",
    {
      class: `status-line status-${st.status}`,
      title: text,
      onclick: () => select(s.session_id, target.w.window_id, target.blockId, { focusServer: true }),
    },
    text,
  );
}

function blockName(blockId: string, fallback?: string) {
  return store.titles.get(blockId) || fallback || "shell";
}

function windowName(w: WindowView, i: number) {
  const blocks = orderedBlocks(w);
  const first = blocks.find((b) => b.block_id === w.focused_block_id) ?? blocks[0];
  if (w.label && !/^Window [0-9a-f]{8}$/.test(w.label)) return w.label;
  const fallback = t(`タブ ${i + 1}`, `Tab ${i + 1}`);
  return first ? blockName(first.block_id, fallback) : fallback;
}

function renderSidebar() {
  const list = $("#session-list");
  const items = store.sessions.map((s, si) => {
    const v = s.view;
    const isCurrent = current?.sessionId === s.session_id;
    const open = expanded.has(s.session_id) || isCurrent;
    const allStatus = worstStatus((v?.windows ?? []).flatMap((w) => windowBlocks(w).map((b) => store.status.get(b.block_id))));
    const header = h(
      "div",
      { class: `session-row${isCurrent ? " current" : ""}` },
      h(
        "button",
        {
          class: "twisty",
          "aria-label": open ? t("たたむ", "Collapse") : t("開く", "Expand"),
          onclick: () => {
            if (expanded.has(s.session_id)) expanded.delete(s.session_id);
            else expanded.add(s.session_id);
            saveCurrent();
            render();
          },
        },
        open ? "▾" : "▸",
      ),
      h(
        "button",
        { class: "session-name", onclick: () => select(s.session_id, undefined, undefined, { focusServer: false }) },
        statusDot(allStatus),
        h("span", { class: "label" }, s.label),
        h("span", { class: "count" }, v ? String(v.windows.length) : "…"),
      ),
      h("button", {
        class: "more",
        "aria-label": t("セッションのメニュー", "Session menu"),
        onclick: (e: Event) =>
          menu(e.currentTarget as HTMLElement, [
            { label: t("新しいタブ", "New tab"), run: () => newWindow(s) },
            { label: t("名前を変更", "Rename"), run: () => renameSession(s) },
            si > 0 ? { label: t("上へ移動", "Move up"), run: () => moveSession(s, -1) } : null,
            si < store.sessions.length - 1 ? { label: t("下へ移動", "Move down"), run: () => moveSession(s, 1) } : null,
            null,
            { label: t("セッションを閉じる", "Close session"), run: () => closeSession(s), danger: true },
          ]),
      }, "⋯"),
    );
    const windows =
      open && v
        ? h(
            "div",
            { class: "windows" },
            ...v.windows.map((w, wi) => {
              const blocks = orderedBlocks(w);
              const st = worstStatus(blocks.map((b) => store.status.get(b.block_id)));
              const isCur = current?.windowId === w.window_id;
              return h(
                "div",
                { class: `window-row${isCur ? " current" : ""}${v.active_window_id === w.window_id ? " active" : ""}` },
                h(
                  "button",
                  { class: "window-name", onclick: () => select(s.session_id, w.window_id, undefined, { focusServer: true }) },
                  statusDot(st),
                  h("span", { class: "label" }, windowName(w, wi)),
                  blocks.length > 1 ? h("span", { class: "count" }, t(`${blocks.length} ペイン`, `${blocks.length} panes`)) : null,
                ),
                h("button", {
                  class: "more",
                  "aria-label": t("タブのメニュー", "Tab menu"),
                  onclick: (e: Event) =>
                    menu(e.currentTarget as HTMLElement, [
                      { label: t("名前を変更", "Rename"), run: () => renameWindow(s, w) },
                      null,
                      { label: t("タブを閉じる", "Close tab"), run: () => closeWindow(s, w), danger: true },
                    ]),
                }, "⋯"),
                statusLine(s, blocks.map((b) => ({ w, b }))),
              );
            }),
            h("button", { class: "window-add", onclick: () => newWindow(s) }, t("＋ 新しいタブ", "＋ New tab")),
          )
        : null;
    // What the most urgent program says, one line; tapping it opens that pane.
    // Shown on the session only while its tabs are folded away.
    const msg = !open ? statusLine(s, v ? (v.windows ?? []).flatMap((w) => orderedBlocks(w).map((b) => ({ w, b }))) : []) : null;
    return h("div", { class: "session" }, header, msg, windows);
  });
  if (!items.length) items.push(h("div", { class: "empty-list" }, rex.state === "open" ? t("セッションがありません", "No sessions") : t("接続中…", "Connecting…")));
  list.replaceChildren(...items);
}

function renderTopbar() {
  const s = current ? store.session(current.sessionId) : null;
  const w = s?.view?.windows.find((w) => w.window_id === current?.windowId);
  const wi = s?.view?.windows.findIndex((x) => x === w) ?? 0;
  $("#title").replaceChildren(
    h("span", { class: "title-session" }, s?.label ?? "Rex"),
    w ? h("span", { class: "title-sep" }, " / ") : "",
    w ? h("span", { class: "title-window" }, windowName(w, wi)) : "",
  );

  // Tabs of the current session.
  const tabs = $("#tabs");
  if (s?.view) {
    tabs.replaceChildren(
      ...s.view.windows.map((x, i) => {
        const st = worstStatus(orderedBlocks(x).map((b) => store.status.get(b.block_id)));
        return h(
          "button",
          { class: `tab${x.window_id === current?.windowId ? " current" : ""}`, onclick: () => select(s.session_id, x.window_id, undefined, { focusServer: true }) },
          statusDot(st),
          windowName(x, i),
        );
      }),
      h("button", { class: "tab tab-add", "aria-label": t("新しいタブ", "New tab"), onclick: () => newWindow(s) }, "＋"),
    );
    tabs.hidden = false;
  } else tabs.hidden = true;

  // Panes of the current tab.
  const panes = $("#panes");
  const blocks = w ? orderedBlocks(w) : [];
  if (blocks.length > 1) {
    panes.replaceChildren(
      ...blocks.map((b, i) =>
        h(
          "button",
          {
            class: `pane${b.block_id === current?.blockId ? " current" : ""}`,
            onclick: () => select(s!.session_id, w!.window_id, b.block_id, { focusServer: true }),
          },
          statusDot(store.status.get(b.block_id) ?? null),
          `${i + 1}: ${blockName(b.block_id, b.label)}`,
        ),
      ),
    );
    panes.hidden = false;
  } else panes.hidden = true;
}

function renderStatus() {
  const dot = $("#conn");
  dot.className = `conn conn-${rex.state}`;
  dot.title = rex.state === "open" ? t("接続中", "Connected") : rex.state === "connecting" ? t("接続しています", "Connecting") : t("切断", "Disconnected");
  const el = $("#term-status");
  const show = rex.state !== "open" ? (rex.state === "connecting" ? t("接続しています…", "Connecting…") : t("切断されました。再接続します…", "Disconnected. Reconnecting…")) : termStatus && termStatus !== "ready" ? termStatus : "";
  el.textContent = show === "closed" ? t("このペインは閉じられました", "This pane was closed") : show;
  el.hidden = !show;
}

// Six keys a row on the left; the arrows sit in a block on the right
// (see .kb-up etc. in style.css).
// Text keys (slot) type their text without Enter; a long press changes it.
const KEYS: { label: string; key?: string; mod?: "ctrl" | "alt" | "shift"; slot?: number; act?: string; wide?: boolean; cls?: string }[] = [
  { label: "⌨", act: "keyboard" },
  { label: "Esc", key: "escape" },
  { label: "Tab", key: "tab" },
  { label: "Ctrl", mod: "ctrl" },
  { label: "Alt", mod: "alt" },
  { label: "Shift", mod: "shift" },
  { label: "^C", act: "ctrl-c" },
  { label: "", slot: 0 },
  { label: "", slot: 1 },
  { label: "", slot: 2 },
  { label: "", slot: 3 },
  { label: t("貼付", "Paste"), act: "paste", wide: true },
  { label: "←", key: "arrow_left", cls: "kb-left" },
  { label: "↑", key: "arrow_up", cls: "kb-up" },
  { label: "→", key: "arrow_right", cls: "kb-right" },
  { label: "↓", key: "arrow_down", cls: "kb-down" },
  { label: "+", act: "attach", cls: "kb-attach" },
  { label: "★", act: "snippets", cls: "kb-snip" },
];

const TEXT_KEYS = ["/", "-", "|", "~"];
function loadTextKeys(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem("rex-web.textkeys") ?? "null");
    if (Array.isArray(v)) return TEXT_KEYS.map((d, i) => (typeof v[i] === "string" && v[i] ? v[i] : d));
  } catch {}
  return [...TEXT_KEYS];
}
async function editTextKey(slot: number) {
  const list = loadTextKeys();
  const text = await dialog({
    title: t("キーの文字を変える", "Change this key"),
    message: t(`タップでこの文字を入力します（Enter は送りません）。空にすると「${TEXT_KEYS[slot]}」に戻ります。`, `A tap types this text (no Enter). Leave it empty to go back to "${TEXT_KEYS[slot]}".`),
    value: list[slot],
    ok: t("保存", "Save"),
  });
  if (text === null) return;
  list[slot] = text || TEXT_KEYS[slot]!;
  localStorage.setItem("rex-web.textkeys", JSON.stringify(list));
  renderKeybar();
}

function renderKeybar() {
  const bar = $("#keybar");
  const mods = input.mods;
  const texts = loadTextKeys();
  bar.replaceChildren(
    ...KEYS.map((k) => {
      const on = k.mod ? mods[k.mod] : false;
      const locked = k.mod ? input.locked[k.mod] : false;
      const text = k.slot !== undefined ? texts[k.slot]! : undefined;
      // A long press on a text key edits it instead of typing.
      let timer = 0;
      let long = false;
      const cancel = () => clearTimeout(timer);
      return h(
        "button",
        {
          class: `kb${on ? " on" : ""}${locked ? " locked" : ""}${k.wide ? " wide" : ""}${text !== undefined ? " kb-text" : ""}${k.cls ? ` ${k.cls}` : ""}`,
          onpointerdown: (e: Event) => {
            // Keep the soft keyboard open: don't take focus from the textarea.
            e.preventDefault();
            if (k.slot === undefined) return;
            long = false;
            timer = window.setTimeout(() => {
              long = true;
              editTextKey(k.slot!);
            }, 500);
          },
          onpointerup: cancel,
          onpointercancel: cancel,
          onpointerleave: cancel,
          oncontextmenu: (e: Event) => k.slot !== undefined && e.preventDefault(),
          onclick: async () => {
            if (long) {
              long = false;
              return;
            }
            if (k.mod) input.toggleMod(k.mod);
            else if (k.key) input.pressKey(k.key);
            else if (text !== undefined) input.typeText(text);
            else if (k.act === "ctrl-c") sink.key({ key: "key_c", mods: "ctrl", text: "", unshifted_codepoint: 99 });
            else if (k.act === "keyboard") {
              // Go by whether the keyboard is on screen, not by focus: the
              // back button hides it and leaves the textarea focused.
              if (keyboardVisible()) ime.blur();
              else input.focus();
            } else if (k.act === "attach") {
              pickFiles();
            } else if (k.act === "snippets") {
              openSnippets();
            } else if (k.act === "paste") {
              try {
                const text = await navigator.clipboard.readText();
                if (text) sink.paste(text);
              } catch {
                const text = await dialog({ title: t("貼り付け", "Paste"), message: t("クリップボードを読めませんでした。ここに貼り付けてください。", "Couldn't read the clipboard. Paste here instead."), value: "", ok: t("送る", "Send") });
                if (text) sink.paste(text);
              }
            }
          },
        },
        // Word keys (Esc, Shift…) draw the capital big and the rest small, so
        // "Shift" still fits a narrow key.
        ...(text !== undefined ? [text] : /^[A-Z][a-z]+$/.test(k.label) ? [h("span", { class: "kb-cap" }, k.label.charAt(0)), h("span", { class: "kb-rest" }, k.label.slice(1))] : [k.label]),
      );
    }),
  );
}

// ---------------------------------------------------------------------------
// Files from the phone: saved on the Mac, then their paths are typed into
// the terminal (the + key, or Android's share sheet via sw.js).

function shellQuote(p: string) {
  return /^[\w@%+=:,./~-]+$/.test(p) ? p : `'${p.replace(/'/g, "'\\''")}'`;
}

async function uploadFiles(files: File[]) {
  if (!current || !files.length) return;
  const paths: string[] = [];
  for (const [i, f] of files.entries()) {
    toast(files.length > 1 ? t(`送信中 ${i + 1}/${files.length}: ${f.name}`, `Sending ${i + 1}/${files.length}: ${f.name}`) : t(`送信中: ${f.name}`, `Sending ${f.name}`));
    try {
      const res = await fetch("./api/upload", { method: "POST", headers: { "x-file-name": encodeURIComponent(f.name || "file") }, body: f });
      if (!res.ok) throw new Error(res.status === 413 ? t("大きすぎます", "too large") : String(res.status));
      paths.push((await res.json()).path);
    } catch (err) {
      toast(t(`送れませんでした: ${f.name}（${String(err)}）`, `Couldn't send ${f.name} (${String(err)})`));
      return;
    }
  }
  sink.paste(paths.map(shellQuote).join(" ") + " ");
  toast(paths.length > 1 ? t(`${paths.length} 個のファイルを送り、パスを貼り付けました`, `Sent ${paths.length} files and pasted their paths`) : t("ファイルを送り、パスを貼り付けました", "Sent the file and pasted its path"));
}

function pickFiles() {
  const el = document.createElement("input");
  el.type = "file";
  el.multiple = true;
  el.onchange = () => uploadFiles([...(el.files ?? [])]);
  el.click();
}

// Android's share sheet: sw.js keeps what was shared in a cache and opens
// ./?share=1. Ask before sending it to the pane that is open.
async function receiveShare() {
  const q = new URLSearchParams(location.search);
  if (!q.has("share")) return;
  history.replaceState(null, "", location.pathname);
  const end = Date.now() + 15000;
  while ((!current || rex.state !== "open") && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
  const cache = await caches.open("rex-web-share");
  const keys = await cache.keys();
  const files: File[] = [];
  let text = "";
  for (const req of keys) {
    const res = await cache.match(req);
    if (!res) continue;
    if (new URL(req.url).pathname.endsWith("/text")) text = await res.text();
    else files.push(new File([await res.blob()], decodeURIComponent(res.headers.get("x-file-name") ?? "file"), { type: res.headers.get("content-type") ?? "" }));
  }
  if (!files.length && !text) return;
  if (!current) return toast(t("共有を受け取るペインがありません", "No pane to send it to"));
  const where = blockName(current.blockId);
  // Show what will be sent: text goes into the terminal as typed input.
  const preview = [
    ...files.map((f) => `📎 ${f.name}`),
    ...(text ? [text.length > 300 ? `${text.slice(0, 300)}…` : text] : []),
  ].join("\n");
  const ok = await dialog({
    title: t(`「${where}」に送りますか？`, `Send to “${where}”?`),
    message: preview,
    ok: t("送る", "Send"),
  });
  for (const req of keys) await cache.delete(req);
  if (ok === null) return;
  if (files.length) await uploadFiles(files);
  if (text) sink.paste(text);
}

// ---------------------------------------------------------------------------
// Snippets (the ★ key): phrases sent with Enter in one tap.

const DEFAULT_SNIPPETS = ["/clear", "/compact", "yes", "continue", "git status"];

function loadSnippets(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem("rex-web.snippets") ?? "null");
    if (Array.isArray(v) && v.every((x) => typeof x === "string")) return v;
  } catch {}
  return [...DEFAULT_SNIPPETS];
}

function saveSnippets(list: string[]) {
  localStorage.setItem("rex-web.snippets", JSON.stringify(list));
}

function sendSnippet(text: string) {
  sink.text(text);
  sink.key({ key: "enter", mods: "", text: "", unshifted_codepoint: 13 });
}

function openSnippets() {
  const anchor = document.querySelector<HTMLElement>(".kb-snip");
  if (!anchor) return;
  const list = loadSnippets();
  menu(anchor, [
    ...list.map((text) => ({ label: text, run: () => sendSnippet(text) })),
    null,
    {
      label: t("追加…", "Add…"),
      run: async () => {
        const text = await dialog({ title: t("よく使う入力を追加", "Add a snippet"), message: t("タップすると、この文字と Enter を送ります。", "A tap sends this text and Enter."), value: "", ok: t("追加", "Add") });
        if (text?.trim()) saveSnippets([...loadSnippets(), text.trim()]);
      },
    },
    list.length
      ? {
          label: t("削除…", "Remove…"),
          danger: true,
          run: () => menu(anchor, list.map((s, i) => ({ label: t(`削除: ${s}`, `Remove: ${s}`), danger: true, run: () => saveSnippets(list.filter((_, j) => j !== i)) }))),
        }
      : null,
  ]);
}

// ---------------------------------------------------------------------------
// Sharing a pane with the Mac. With "fit" on, the phone sizes the pane; while
// someone uses the Mac (its keyboard or mouse, more recently than this
// phone) the pane goes back to the Mac's size, until the phone is used again.

let phoneUsedAt = Date.now();
let macInUse = false;
function phoneUsed() {
  phoneUsedAt = Date.now();
  macInUse = false;
  if (view?.resumeFit()) toast(t("この画面の大きさに戻しました", "Fitted to this screen again"));
}
for (const ev of ["pointerdown", "keydown"] as const) document.addEventListener(ev, phoneUsed, { capture: true, passive: true });

async function checkMac() {
  if (!settings.yieldToMac || !view?.fit || view.fitIsPaused || document.hidden) return;
  try {
    const { idle } = await fetch("./api/mac-idle", { cache: "no-store" }).then((r) => r.json());
    if (typeof idle !== "number") return;
    const macUsedAt = Date.now() - idle * 1000;
    if (macUsedAt <= phoneUsedAt + 1500) return;
    macInUse = true;
    if (view?.pauseFit()) toast(t("Mac が使われているので、Mac の大きさに戻しました。触ると戻ります", "The Mac is in use, so the pane is back to its size. Touch to fit again"));
  } catch {}
}
setInterval(checkMac, 2500);

function renderReflow() {
  const b = $("#reflow-btn");
  b.classList.toggle("on", settings.reflow);
  b.setAttribute("aria-pressed", String(settings.reflow));
}
$("#reflow-btn").addEventListener("click", () => {
  settings.reflow = !settings.reflow;
  saveSettings();
  view?.setReflow(settings.reflow);
  renderReflow();
  toast(settings.reflow ? t("読みやすい表示：この画面の幅で折り返します", "Readable view: wrapped to this screen") : t("通常の表示に戻しました", "Back to the normal view"));
});

function renderSettings() {
  renderReflow();
  $("#font-size").textContent = `${settings.fontSize}px`;
  ($("#fit") as HTMLInputElement).checked = settings.fit;
  ($("#yield-mac") as HTMLInputElement).checked = settings.yieldToMac;
  $("#yield-mac-row").hidden = !settings.fit;
  ($("#follow-focus") as HTMLInputElement).checked = settings.followFocus;
}

function render() {
  renderSidebar();
  renderTopbar();
  renderStatus();
  renderSettings();
}

// ---------------------------------------------------------------------------
// Sidebar open/close

const app = $("#app");
function isMobile() {
  return matchMedia("(max-width: 900px)").matches;
}
function toggleSidebar(open?: boolean) {
  const next = open ?? !app.classList.contains("sidebar-open");
  app.classList.toggle("sidebar-open", next);
}
function closeSidebarOnMobile() {
  if (isMobile()) toggleSidebar(false);
}
$("#menu-btn").addEventListener("click", () => toggleSidebar());
$("#scrim").addEventListener("click", () => toggleSidebar(false));
$("#new-session").addEventListener("click", () => newSession());
if (!isMobile()) toggleSidebar(true);

// Pane menu in the top bar.
$("#pane-menu").addEventListener("click", (e) =>
  menu(e.currentTarget as HTMLElement, [
    { label: t("右に分割", "Split right"), run: () => splitPane("horizontal") },
    { label: t("下に分割", "Split down"), run: () => splitPane("vertical") },
    { label: t("テキストを選択…", "Select text…"), run: () => openTextView() },
    { label: t("画面のテキストをコピー", "Copy screen text"), run: () => copyScreen() },
    { label: t("画面をクリア", "Clear screen"), run: () => current && rex.call("block.method", { session_id: current.sessionId, block_id: current.blockId, method: "clear", args: {} }) },
    { label: t("再読み込み", "Reload"), run: () => reloadApp() },
    null,
    { label: t("ペインを閉じる", "Close pane"), run: () => closePane(), danger: true },
  ]),
);

// ---------------------------------------------------------------------------
// Updates. An installed PWA has no reload button, so the app reloads itself
// on request and tells when the server has a newer build (dist/version.json).

function reloadApp() {
  // Hand the pane back first, so the Mac gets its size back meanwhile.
  view?.release();
  location.reload();
}

let loadedVersion: string | null = null;

async function checkVersion() {
  try {
    const { version } = await fetch("./version.json", { cache: "no-store" }).then((r) => r.json());
    if (typeof version !== "string") return;
    loadedVersion ??= version;
    $("#update-bar").hidden = version === loadedVersion;
  } catch {}
}

$("#update-reload").addEventListener("click", () => reloadApp());
$("#update-later").addEventListener("click", () => ($("#update-bar").hidden = true));
checkVersion();
setInterval(checkVersion, 5 * 60_000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) checkVersion();
});

async function copyScreen() {
  const c = current;
  if (!c) return;
  const res = await rex.call("block.method", { session_id: c.sessionId, block_id: c.blockId, method: "format", args: { format: "text" } });
  const text = String(res.content ?? "");
  try {
    await navigator.clipboard.writeText(text);
    toast(t("コピーしました", "Copied"));
  } catch {
    showTextDialog(t("画面のテキスト", "Screen text"), text);
  }
}

// The screen and scrollback as selectable text, scrolled to the bottom.
// Selection and copy use the OS's own handles and menu.
// The newest part of the screen and scrollback as plain text, at most about
// 800 KB: a long result comes in parts, so read from near its end.
async function terminalText(c: Current): Promise<{ text: string; cut: boolean }> {
  const base = { session_id: c.sessionId, block_id: c.blockId };
  const LIMIT = 800_000;
  const first = await rex.call("block.method", { ...base, method: "format", args: { format: "text", trim: true, unwrap: true, max_bytes: 4096 } });
  if (!first.id) return { text: String(first.content ?? ""), cut: false };
  const total = Number(first.total ?? 0);
  let offset = Math.max(0, total - LIMIT);
  const start = offset;
  const cut = offset > 0;
  let text = offset === 0 ? String(first.content ?? "") : "";
  if (offset === 0) offset = new TextEncoder().encode(text).length;
  for (;;) {
    const part = await rex.call("block.method", { ...base, method: "blob_read", args: { id: first.id, offset, max_bytes: 960_000 } });
    const data = String(part.data ?? "");
    text += data;
    const lead = offset === start ? (data.match(/^\uFFFD{1,3}/)?.[0].length ?? 0) : 0;
    offset += new TextEncoder().encode(data).length - lead * 2;
    if (part.eof || !data) break;
  }
  // Starting partway, the first line is a fragment.
  if (cut) text = text.slice(text.indexOf("\n") + 1);
  return { text, cut };
}

let textViewText = "";
let marks: HTMLElement[] = [];
let markIndex = -1;

async function openTextView() {
  const c = current;
  if (!c) return;
  const root = $("#textview");
  const pre = $("#textview-body");
  pre.textContent = t("読み込み中…", "Loading…");
  pre.style.fontSize = `${settings.fontSize}px`;
  $<HTMLInputElement>("#textview-search").value = "";
  $("#textview-count").textContent = "";
  root.hidden = false;
  ime.blur();
  try {
    const { text, cut } = await terminalText(c);
    textViewText = (cut ? t("…（古い部分は省略）\n", "… (older output left out)\n") : "") + text.replace(/\n+$/, "");
  } catch (err) {
    textViewText = t(`読み込めませんでした: ${String(err)}`, `Couldn't load: ${String(err)}`);
  }
  pre.textContent = textViewText;
  marks = [];
  pre.scrollTop = pre.scrollHeight;
}

// Find in the text view: every match is marked, the current one stands out.
function searchTextView(query: string) {
  const pre = $("#textview-body");
  marks = [];
  markIndex = -1;
  if (!query) {
    pre.textContent = textViewText;
    $("#textview-count").textContent = "";
    return;
  }
  // Match on the original text: lowercasing can change lengths (İ → i̇).
  const re = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
  const parts: Node[] = [];
  let at = 0;
  for (const match of textViewText.matchAll(re)) {
    if (marks.length >= 5000) break;
    const i = match.index!;
    parts.push(document.createTextNode(textViewText.slice(at, i)));
    const m = h("mark", {}, match[0]);
    marks.push(m);
    parts.push(m);
    at = i + match[0].length;
  }
  parts.push(document.createTextNode(textViewText.slice(at)));
  pre.replaceChildren(...parts);
  // Start from the newest match, like searching back through a terminal.
  gotoMark(marks.length - 1);
}

function gotoMark(i: number) {
  if (!marks.length) {
    $("#textview-count").textContent = t("0 件", "No matches");
    return;
  }
  marks[markIndex]?.classList.remove("current");
  markIndex = (i + marks.length) % marks.length;
  const m = marks[markIndex]!;
  m.classList.add("current");
  m.scrollIntoView({ block: "center" });
  $("#textview-count").textContent = `${markIndex + 1}/${marks.length}`;
}

let searchTimer: ReturnType<typeof setTimeout> | null = null;
$("#textview-search").addEventListener("input", (e) => {
  const q = (e.target as HTMLInputElement).value;
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => searchTextView(q), 200);
});
$("#textview-search").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    gotoMark(markIndex + (e.shiftKey ? 1 : -1));
  }
});
$("#textview-prev").addEventListener("click", () => gotoMark(markIndex - 1));
$("#textview-next").addEventListener("click", () => gotoMark(markIndex + 1));

function closeTextView() {
  getSelection()?.removeAllRanges();
  $("#textview").hidden = true;
}

$("#textview-close").addEventListener("click", () => closeTextView());
$("#textview-copy").addEventListener("click", async () => {
  const sel = getSelection()?.toString() ?? "";
  const text = sel || $("#textview-body").textContent || "";
  try {
    await navigator.clipboard.writeText(text);
    toast(sel ? t("選択部分をコピーしました", "Copied the selection") : t("すべてコピーしました", "Copied all"));
  } catch {
    toast(t("コピーできませんでした", "Couldn't copy"));
  }
});
// Keep the text selection when tapping the buttons.
for (const id of ["#textview-copy", "#textview-close"]) $(id).addEventListener("pointerdown", (e) => e.preventDefault());

// When the clipboard API is unavailable, show the text so that the OS's own
// selection and copy can take it.
function showTextDialog(title: string, text: string) {
  const root = $("#dialog");
  const ta = h("textarea", { class: "field copy-area", readonly: true }) as HTMLTextAreaElement;
  ta.value = text;
  root.replaceChildren(
    h("div", { class: "dialog-scrim", onclick: () => (root.hidden = true) }),
    h("div", { class: "dialog-card" }, h("h2", {}, title), ta, h("div", { class: "dialog-actions" }, h("button", { class: "btn btn-primary", onclick: () => (root.hidden = true) }, t("閉じる", "Close")))),
  );
  root.hidden = false;
  ta.select();
}

// Settings controls.
$("#font-dec").addEventListener("click", () => setFont(settings.fontSize - 1));
$("#font-inc").addEventListener("click", () => setFont(settings.fontSize + 1));
function setFont(px: number) {
  settings.fontSize = Math.max(8, Math.min(28, px));
  saveSettings();
  view?.setFontSize(settings.fontSize);
  renderSettings();
}
$("#fit").addEventListener("change", (e) => {
  settings.fit = (e.target as HTMLInputElement).checked;
  saveSettings();
  view?.setFit(settings.fit);
  renderSettings();
});
$("#yield-mac").addEventListener("change", (e) => {
  settings.yieldToMac = (e.target as HTMLInputElement).checked;
  saveSettings();
  if (!settings.yieldToMac) view?.resumeFit();
});
$("#follow-focus").addEventListener("change", (e) => {
  settings.followFocus = (e.target as HTMLInputElement).checked;
  saveSettings();
});

// ---------------------------------------------------------------------------
// Touch, mouse, and wheel on the terminal

const box = $("#term-box");

// One gesture at a time:
//   scroll  a swipe (touch) scrolls
//   select  after a long press (touch) or a drag (mouse), the finger moves
//           the selection's far end; `anchor` is the fixed end
//   handle  dragging one end of an existing selection
type Gesture = {
  x: number;
  y: number;
  lx: number; // the last x, for moving a zoomed view
  moved: boolean;
  acc: number;
  mode: "pending" | "scroll" | "select";
  anchor: Point | null;
  mouse: boolean;
  timer: ReturnType<typeof setTimeout> | null;
};
let gesture: Gesture | null = null;
const LONG_PRESS_MS = 450;

box.addEventListener("contextmenu", (e) => e.preventDefault());

// Two fingers pinch to zoom and move the zoomed view.
const touches = new Map<number, { x: number; y: number }>();
let pinch: { d0: number; ids: [number, number] } | null = null;
function touchPair() {
  const [a, b] = pinch ? pinch.ids.map((id) => touches.get(id)) : [...touches.values()];
  if (!a || !b) return null;
  return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

box.addEventListener("pointerdown", (e) => {
  if (!view) return;
  if (e.pointerType === "mouse" && e.button !== 0) return;
  const mouse = e.pointerType === "mouse";
  if (!mouse) {
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.size === 2) {
      // A second finger: this is a pinch, not a tap, swipe or long press.
      if (gesture?.timer) clearTimeout(gesture.timer);
      gesture = null;
      const p = touchPair()!;
      const [i0, i1] = [...touches.keys()];
      pinch = { d0: Math.max(1, p.d), ids: [i0!, i1!] };
      view.pinchStart(p.x, p.y);
      return;
    }
    if (touches.size > 2 || pinch) return;
  }
  const g: Gesture = { x: e.clientX, y: e.clientY, lx: e.clientX, moved: false, acc: 0, mode: "pending", anchor: null, mouse, timer: null };
  if (!mouse) {
    g.timer = setTimeout(() => {
      g.timer = null;
      if (g.mode !== "pending" || g.moved || !view) return;
      // Long press: open the text as a page of plain text, where the OS's own
      // selection handles and copy menu work.
      g.mode = "scroll";
      navigator.vibrate?.(12);
      openTextView();
    }, LONG_PRESS_MS);
  }
  gesture = g;
  try {
    box.setPointerCapture(e.pointerId);
  } catch {}
});

box.addEventListener("pointermove", (e) => {
  if (touches.has(e.pointerId)) touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch && view) {
    const p = touchPair();
    if (p) view.pinchMove(p.d / pinch.d0, p.x, p.y);
    return;
  }
  const g = gesture;
  if (!g || !view) return;
  // A finger wobbles more than a mouse: allow more before a tap becomes a swipe.
  const slop = g.mouse ? 4 : 14;
  const far = Math.abs(e.clientY - g.y) >= slop || Math.abs(e.clientX - g.x) >= slop;
  if (g.mode === "select") {
    g.moved = true;
    const cell = view.cellAt(e.clientX, e.clientY - (g.mouse ? 0 : view.cellHeight * 0.6));
    setSelection(orderSelection(g.anchor!, cell));
    return;
  }
  if (!g.moved && !far) return;
  g.moved = true;
  if (g.timer) clearTimeout(g.timer);
  g.timer = null;
  if (g.mouse) {
    // Mouse drag selects from where the button went down.
    if ((e.buttons & 1) === 0) return;
    g.mode = "select";
    g.anchor = view.cellAt(g.x, g.y);
    setSelection(orderSelection(g.anchor, view.cellAt(e.clientX, e.clientY)));
    return;
  }
  g.mode = "scroll";
  const dx = e.clientX - g.lx;
  let dy = e.clientY - g.y;
  g.lx = e.clientX;
  g.y = e.clientY;
  // Zoomed in, a drag moves the view first; past its edge it scrolls.
  if (view.zoomLevel > 1) dy = view.panBy(dx, dy);
  g.acc += dy;
  const lines = Math.trunc(g.acc / view.cellHeight);
  if (lines) {
    g.acc -= lines * view.cellHeight;
    scrollBy(-lines, e.clientX, e.clientY);
  }
});

function endTouch(e: PointerEvent) {
  touches.delete(e.pointerId);
  if (pinch && !pinch.ids.every((id) => touches.has(id))) {
    pinch = null;
    view?.pinchEnd();
    // The finger still down mustn't turn into a tap or swipe.
    gesture = null;
    return true;
  }
  return pinch !== null || touches.size > 0;
}

box.addEventListener("pointerup", (e) => {
  if (e.pointerType !== "mouse" && endTouch(e)) return;
  const g = gesture;
  gesture = null;
  if (!g) return;
  if (g.timer) clearTimeout(g.timer);
  if (g.mode === "select") {
    showSelectionBar();
    return;
  }
  if (!g.moved) {
    if (view?.selection) clearSelection();
    else {
      // A program that reads the mouse (Claude Code, vim, less) gets the
      // tap or click, so its buttons such as "Jump to bottom" work.
      sendClick(g.x, g.y);
      // On touch, only the ⌨ key opens the soft keyboard; a mouse click
      // focuses so a hardware keyboard can type.
      if (g.mouse) input.focus();
    }
  }
});

function sendClick(clientX: number, clientY: number) {
  // In the reflowed view, cells don't line up with the real terminal.
  if (!view || !current || view.reflowing) return;
  const m = view.modes();
  if (!m.mouse) return;
  const { col, row } = view.cellAt(clientX, clientY);
  if (m.sgr) {
    sink.text(`\x1b[<0;${col + 1};${row + 1}M\x1b[<0;${col + 1};${row + 1}m`);
  } else if (col < 223 && row < 223) {
    const c = (n: number) => String.fromCharCode(32 + n);
    sink.text(`\x1b[M${c(0)}${c(col + 1)}${c(row + 1)}\x1b[M${c(3)}${c(col + 1)}${c(row + 1)}`);
  }
}
box.addEventListener("pointercancel", (e) => {
  endTouch(e);
  if (gesture?.timer) clearTimeout(gesture.timer);
  gesture = null;
});

// Dragging the round handles at either end of a selection.
for (const which of ["start", "end"] as const) {
  const el = $(`#sel-${which}`);
  el.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    $("#sel-bar").hidden = true;
  });
  el.addEventListener("pointermove", (e) => {
    if (!el.hasPointerCapture(e.pointerId) || !view?.selection) return;
    const s = view.selection;
    const fixed = which === "start" ? { col: s.endCol, row: s.endRow } : { col: s.startCol, row: s.startRow };
    // The finger covers the text: aim a little above it.
    const cell = view.cellAt(e.clientX, e.clientY - view.cellHeight * 1.2);
    setSelection(orderSelection(fixed, cell));
  });
  el.addEventListener("pointerup", (e) => {
    el.releasePointerCapture(e.pointerId);
    showSelectionBar();
  });
}

function setSelection(sel: Selection | null) {
  if (!view) return;
  view.setSelection(sel);
  placeHandles();
  if (!sel) $("#sel-bar").hidden = true;
}

function clearSelection() {
  setSelection(null);
}

function placeHandles() {
  const sel = view?.selection;
  for (const which of ["start", "end"] as const) {
    const el = $(`#sel-${which}`);
    if (!sel || !view) {
      el.hidden = true;
      continue;
    }
    const r = which === "start" ? view.cellClientRect(sel.startCol, sel.startRow) : view.cellClientRect(sel.endCol, sel.endRow);
    const x = which === "start" ? r.left : r.left + r.width;
    el.style.left = `${x}px`;
    el.style.top = `${r.top + r.height}px`;
    el.hidden = false;
  }
}

function showSelectionBar() {
  const sel = view?.selection;
  const bar = $("#sel-bar");
  if (!sel || !view) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  const top = view.cellClientRect(sel.startCol, sel.startRow);
  const bottom = view.cellClientRect(sel.endCol, sel.endRow);
  const above = top.top - bar.offsetHeight - 10;
  const y = above > 60 ? above : bottom.top + bottom.height + 28;
  const x = Math.min(Math.max(8, top.left), innerWidth - bar.offsetWidth - 8);
  bar.style.top = `${Math.min(y, innerHeight - bar.offsetHeight - 8)}px`;
  bar.style.left = `${x}px`;
}

async function copySelection() {
  const text = view?.selectedText() ?? "";
  if (!text) return;
  clearSelection();
  try {
    await navigator.clipboard.writeText(text);
    toast(t("コピーしました", "Copied"));
  } catch {
    showTextDialog(t("選択したテキスト", "Selected text"), text);
  }
}

$("#sel-copy").addEventListener("click", () => copySelection());
$("#sel-all").addEventListener("click", () => {
  const f = view?.frame;
  if (!f) return;
  setSelection({ startCol: 0, startRow: 0, endCol: f.cols - 1, endRow: f.rows - 1 });
  showSelectionBar();
});
$("#sel-close").addEventListener("click", () => clearSelection());
for (const id of ["#sel-copy", "#sel-all", "#sel-close"]) $(id).addEventListener("pointerdown", (e) => e.preventDefault());

// Cmd+C (or Ctrl+Shift+C) copies a selection; without one the keys go on
// to the terminal as usual.
document.addEventListener(
  "keydown",
  (e) => {
    const copyKey = (e.metaKey && !e.ctrlKey && e.key.toLowerCase() === "c") || (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "c");
    if (copyKey && view?.selection) {
      e.preventDefault();
      e.stopPropagation();
      copySelection();
    } else if (e.key === "Escape" && !$("#textview").hidden) {
      e.preventDefault();
      e.stopPropagation();
      closeTextView();
    } else if (e.key === "Escape" && view?.selection) {
      e.preventDefault();
      e.stopPropagation();
      clearSelection();
    }
  },
  { capture: true },
);
let wheelAcc = 0;
box.addEventListener(
  "wheel",
  (e) => {
    if (!view) return;
    e.preventDefault();
    wheelAcc += e.deltaMode === 1 ? e.deltaY * view.cellHeight : e.deltaY;
    const lines = Math.trunc(wheelAcc / view.cellHeight);
    if (lines) {
      wheelAcc -= lines * view.cellHeight;
      scrollBy(lines, e.clientX, e.clientY);
    }
  },
  { passive: false },
);

// Positive scrolls toward newer output.
function scrollBy(lines: number, clientX: number, clientY: number) {
  if (!view || !current) return;
  if (view.reflowing) {
    view.scrollLines(lines);
    return;
  }
  const m = view.modes();
  if (m.mouse && m.sgr) {
    const { col, row } = view.cellAt(clientX, clientY);
    const btn = lines < 0 ? 64 : 65;
    const seq = `\x1b[<${btn};${col + 1};${row + 1}M`;
    sink.text(seq.repeat(Math.min(10, Math.abs(lines))));
  } else if (m.alt) {
    const key = lines < 0 ? "arrow_up" : "arrow_down";
    for (let i = 0; i < Math.min(10, Math.abs(lines)); i++) sink.key({ key, mods: "", text: "", unshifted_codepoint: 0 });
  } else {
    // The selection is in screen cells, so it no longer matches the text.
    if (view.selection) clearSelection();
    view.scrollLines(lines);
  }
}

// ---------------------------------------------------------------------------
// Connection lifecycle

rex.onState(async (state, resumed) => {
  renderStatus();
  if (state !== "open") return;
  try {
    await store.load();
    reconcile();
    view?.poke(resumed);
  } catch (e: any) {
    toast(t(`読み込みに失敗しました: ${e?.message ?? e}`, `Loading failed: ${e?.message ?? e}`));
  }
});
store.subscribe(() => {
  reconcile();
  render();
});

document.addEventListener("visibilitychange", () => {
  view?.onVisibility(document.hidden);
  if (!document.hidden) rex.poke();
});
addEventListener("online", () => rex.poke());

// Keep the layout above the soft keyboard on mobile.
// The tallest the viewport has been at this width: the height without a
// soft keyboard.
let fullHeight = { width: 0, height: 0 };
function keyboardVisible(): boolean {
  if (document.activeElement !== ime) return false;
  const vv = window.visualViewport;
  if (!vv || !matchMedia("(pointer: coarse)").matches) return true;
  return vv.height < fullHeight.height - 120;
}

if (window.visualViewport) {
  const vv = window.visualViewport;
  const fit = () => {
    if (vv.width !== fullHeight.width) fullHeight = { width: vv.width, height: vv.height };
    else fullHeight.height = Math.max(fullHeight.height, vv.height);
    document.documentElement.style.setProperty("--vvh", `${vv.height}px`);
    window.scrollTo(0, 0);
  };
  vv.addEventListener("resize", fit);
  vv.addEventListener("scroll", fit);
  fit();
}

if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
  // A notification was tapped while the app was open.
  navigator.serviceWorker.addEventListener("message", (e) => {
    const d = e.data;
    if (d?.type === "open" && typeof d.sessionId === "string") select(d.sessionId, d.windowId, d.blockId, { focusServer: true });
  });
}

// ---------------------------------------------------------------------------
// Notifications when a program waits for input (Web Push via the rex-web server)

const pushSupported = "serviceWorker" in navigator && "PushManager" in window && location.protocol === "https:";

async function pushSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

function postJson(path: string, body: unknown) {
  return fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => {
    if (!r.ok) throw new Error(`${r.status}`);
  });
}

function base64UrlBytes(s: string): Uint8Array<ArrayBuffer> {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}

async function setNotify(on: boolean) {
  const box = $<HTMLInputElement>("#notify");
  try {
    if (on) {
      if ((await Notification.requestPermission()) !== "granted") {
        toast(t("通知が許可されていません。ブラウザの設定で許可してください", "Notifications are blocked. Allow them in the browser's settings"));
        box.checked = false;
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const { publicKey } = await fetch("/api/push/key").then((r) => r.json());
      const sub =
        (await reg.pushManager.getSubscription()) ??
        (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlBytes(publicKey) }));
      await postJson("/api/push/subscribe", { ...sub.toJSON(), lang });
      await postJson("/api/push/test", { endpoint: sub.endpoint });
      toast(t("通知をオンにしました", "Notifications on"));
    } else {
      const sub = await pushSubscription();
      if (sub) {
        await postJson("/api/push/unsubscribe", { endpoint: sub.endpoint }).catch(() => {});
        await sub.unsubscribe();
      }
      toast(t("通知をオフにしました", "Notifications off"));
    }
  } catch (err) {
    toast(t(`通知の設定に失敗しました: ${String(err)}`, `Couldn't change notifications: ${String(err)}`));
  }
  await renderNotify();
}

async function renderNotify() {
  const row = $("#notify-row");
  row.hidden = !pushSupported;
  if (!pushSupported) return;
  const sub = await pushSubscription().catch(() => null);
  $<HTMLInputElement>("#notify").checked = !!sub && Notification.permission === "granted";
}

$<HTMLInputElement>("#notify").addEventListener("change", (e) => setNotify((e.target as HTMLInputElement).checked));
renderNotify();

renderKeybar();
render();
receiveShare();
rex.connect().catch(() => renderStatus());
