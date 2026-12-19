import { app, errorText, store } from "./app";
import {
  collectSessionPorts,
  type ResolvedPort,
  type SessionPortsResult,
} from "./core/ports";
import { $, h } from "./dom";
import { t } from "./i18n";
import type { SessionEntry } from "./store";
import {
  menu,
  toast,
  toggleMenu,
  writeClipboard,
  type MenuItem,
} from "./ui/overlay";
import { blockName, windowName } from "./ui/status";

type PreviewSelectResponse = {
  ok?: boolean;
  port?: number;
  url?: string;
  message?: string;
};

export function getSessionPorts(): SessionPortsResult {
  const current = app.current;
  if (!current) return { visible: [], other: [] };
  const session = store.session(current.sessionId);
  if (!session) return { visible: [], other: [] };
  return collectSessionPorts({
    session,
    portsByBlock: store.ports,
    currentWindowId: current.windowId,
    currentBlockId: current.blockId,
  });
}

export function formatPortMenuLabel(
  item: ResolvedPort,
  session: SessionEntry | undefined,
): string {
  const parts = [`:${item.port}`];
  if (item.processName) parts.push(item.processName);
  let label = parts.join(" · ");

  if (!item.inCurrentPane && session) {
    let place: string | undefined;
    if (item.inCurrentWindow) {
      place = blockName(item.blockId, item.blockLabel);
    } else {
      const windows = session.view?.windows ?? [];
      const winIndex = windows.findIndex((w) => w.window_id === item.windowId);
      const win = winIndex >= 0 ? windows[winIndex] : undefined;
      place = win ? windowName(win, winIndex) : item.windowLabel;
    }
    if (place) label += ` (${place})`;
  }
  return label;
}

function showPreviewFallbackDialog(port: number, url: string) {
  const root = $<HTMLDialogElement>("#dialog");
  if (root.open) root.close();
  root.replaceChildren(
    h(
      "div",
      { className: "dialog-card" },
      h("h2", {}, t(`プレビュー :${port}`, `Preview :${port}`)),
      h(
        "p",
        {},
        t(
          "新しいタブを自動で開けませんでした。下のボタンから開くか URL をコピーしてください。",
          "Could not open a new tab automatically. Open the link below or copy the URL.",
        ),
      ),
      h(
        "div",
        { className: "dialog-actions" },
        h(
          "button",
          {
            type: "button",
            className: "btn",
            commandfor: "dialog",
            command: "close",
          },
          t("閉じる", "Close"),
        ),
        h(
          "button",
          {
            type: "button",
            className: "btn",
            onclick: async () => {
              if (await writeClipboard(url))
                toast(t("URL をコピーしました", "Copied URL"));
            },
          },
          t("URL をコピー", "Copy URL"),
        ),
        h(
          "a",
          {
            className: "btn btn-primary",
            href: url,
            target: "_blank",
            rel: "noopener noreferrer",
            onclick: () => root.close(),
          },
          t("開く", "Open"),
        ),
      ),
    ),
  );
  root.showModal();
}

export async function openPreviewPort(item: ResolvedPort): Promise<void> {
  let popup: Window | null;
  try {
    popup = window.open("about:blank", "_blank");
    if (popup) popup.opener = null;
  } catch {
    popup = null;
  }

  try {
    const response = await fetch("./api/preview/select", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        port: item.port,
        blockId: item.blockId,
        sessionId: app.current?.sessionId,
      }),
    });
    const data = (await response
      .json()
      .catch(() => null)) as PreviewSelectResponse | null;
    if (!response.ok || !data?.ok || typeof data.url !== "string") {
      if (popup && !popup.closed) popup.close();
      const reason =
        response.status === 503
          ? t("プレビューサーバーが使えません", "Preview server is unavailable")
          : response.status === 404
            ? t(
                `ポート :${item.port} は待ち受けていません`,
                `Port :${item.port} is not listening`,
              )
            : (data?.message ?? String(response.status));
      toast(
        t(
          `プレビューを開けません: ${reason}`,
          `Couldn't open preview: ${reason}`,
        ),
      );
      return;
    }

    if (popup && !popup.closed) {
      popup.location.replace(data.url);
      return;
    }
    const opened = window.open(data.url, "_blank", "noopener,noreferrer");
    if (opened) return;
    showPreviewFallbackDialog(item.port, data.url);
  } catch (error) {
    if (popup && !popup.closed) popup.close();
    toast(
      t(
        `プレビューを開けません: ${errorText(error)}`,
        `Couldn't open preview: ${errorText(error)}`,
      ),
    );
  }
}

async function refreshCurrentSessionPorts() {
  const sessionId = app.current?.sessionId;
  await store.refreshPortsForSession(sessionId);
  toast(t("ポート一覧を更新しました", "Refreshed listening ports"));
}

function buildPortMenuItems(
  ports: SessionPortsResult,
  session: SessionEntry | undefined,
  includeOther: boolean,
): MenuItem[] {
  const items: MenuItem[] = ports.visible.map((item) => ({
    label: formatPortMenuLabel(item, session),
    run: () => openPreviewPort(item),
  }));

  if (includeOther && ports.other.length > 0) {
    if (items.length > 0) items.push(null);
    for (const item of ports.other) {
      items.push({
        label: formatPortMenuLabel(item, session),
        run: () => openPreviewPort(item),
      });
    }
  }

  if (items.length === 0) {
    items.push({
      label: t("待ち受け中のポートはありません", "No listening ports"),
      run: () => {},
    });
  }

  items.push(null, {
    label: t("ポートを再読み込み", "Refresh ports"),
    run: refreshCurrentSessionPorts,
  });

  return items;
}

export function openPreviewMenu(anchor: HTMLElement): void {
  const session = app.current
    ? store.session(app.current.sessionId)
    : undefined;
  const ports = getSessionPorts();
  if (ports.visible.length === 1) {
    const popover = $("#menu");
    if (popover.matches(":popover-open")) popover.hidePopover();
    void openPreviewPort(ports.visible[0]!);
    return;
  }
  toggleMenu(anchor, buildPortMenuItems(ports, session, false));
}

export async function openAllPortsMenu(anchor: HTMLElement): Promise<void> {
  await store.refreshPortsForSession(app.current?.sessionId);
  const session = app.current
    ? store.session(app.current.sessionId)
    : undefined;
  const ports = getSessionPorts();
  menu(anchor, buildPortMenuItems(ports, session, true));
}
