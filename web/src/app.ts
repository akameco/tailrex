import type { PendingFsOpen } from "./core/fs-open-focus";
import { RexControl } from "./rex";
import { Store } from "./store";
import type { TerminalView } from "./terminal-view";
import { loadVtModule } from "./vt";

export const SHELL_FLAVOR = "com.superlogical.terminal.shell";

const websocketOrigin = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`;
export const CONTROL_URL = `${websocketOrigin}/api/control`;
export const DATA_URL = `${websocketOrigin}/api/data`;

export const rex = new RexControl(CONTROL_URL, {
  name: "tailrex",
  version: "0.1.0",
  platform: "web",
});
export const store = new Store(rex);
export const vtModule = loadVtModule(() => fetch("./rexvt.wasm"));

export type PaneTarget = {
  sessionId: string;
  windowId: string;
  blockId: string;
};

export const app = {
  current: null as PaneTarget | null,
  pendingFsOpen: null as PendingFsOpen | null,
  view: null as TerminalView | null,
  terminalStatus: "",
  macInUse: false,
};

let renderAll = () => {};
export const render = () => renderAll();
export const setRender = (renderer: () => void) => {
  renderAll = renderer;
};

export function blockMethod(
  target: PaneTarget,
  method: string,
  args: Record<string, unknown> = {},
) {
  return rex.call<Record<string, unknown>>("block.method", {
    session_id: target.sessionId,
    block_id: target.blockId,
    method,
    args,
  });
}

export const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
