import { app, errorText, store } from "./app";
import { loopbackLinkPort, type LoopbackLink } from "./core/loopback-link";
import {
  collectSessionPorts,
  formatPortPrimaryLabel,
  type PortlessRouteSummary,
  type ResolvedPort,
  type SessionPortsResult,
} from "./core/ports";
import { isRemoteBlock } from "./core/rex-capabilities";
import { $, h } from "./dom";
import { t } from "./i18n";
import type { SessionEntry } from "./store";
import {
  closeMenu,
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
  httpsPort?: number;
  portlessName?: string;
  url?: string;
  message?: string;
};

export type ActivePreviewItem = {
  port: number;
  httpsPort: number;
  url: string;
  blockId: string;
  portlessHost?: string;
  portlessName?: string;
  generation: number;
};

type PreviewConfigResponse = {
  active?: ActivePreviewItem[];
  portless?: {
    routes?: PortlessRouteSummary[];
    proxyPorts?: number[];
  };
};

let activePreviews: ActivePreviewItem[] = [];
let portlessByPort = new Map<number, PortlessRouteSummary>();
let portlessProxyPorts = new Set<number>();
let configSignature = "";
let syncInflight: Promise<void> | null = null;
let previewConfigListener: (() => void) | undefined;

export function setPreviewConfigListener(listener: () => void): void {
  previewConfigListener = listener;
}

function buildConfigSignature(
  active: readonly ActivePreviewItem[],
  routes: ReadonlyMap<number, PortlessRouteSummary>,
  proxyPorts: ReadonlySet<number>,
): string {
  const activeKey = active
    .map((a) => `${a.httpsPort}:${a.port}:${a.portlessHost ?? ""}`)
    .join(",");
  const routeKey = [...routes.values()]
    .sort((a, b) => a.port - b.port)
    .map((r) => `${r.port}:${r.hostname}`)
    .join(",");
  const proxyKey = [...proxyPorts].sort((a, b) => a - b).join(",");
  return `${activeKey}|${routeKey}|${proxyKey}`;
}

function applyConfigResponse(data: PreviewConfigResponse): void {
  const nextActive = Array.isArray(data.active) ? data.active : [];
  const nextRoutes = new Map<number, PortlessRouteSummary>();
  for (const route of data.portless?.routes ?? []) {
    if (
      typeof route?.port === "number" &&
      typeof route?.hostname === "string"
    ) {
      nextRoutes.set(route.port, route);
    }
  }
  const nextProxyPorts = new Set<number>(
    (data.portless?.proxyPorts ?? []).filter((p) => typeof p === "number"),
  );
  const nextSignature = buildConfigSignature(
    nextActive,
    nextRoutes,
    nextProxyPorts,
  );
  activePreviews = nextActive;
  portlessByPort = nextRoutes;
  portlessProxyPorts = nextProxyPorts;
  if (nextSignature !== configSignature) {
    configSignature = nextSignature;
    previewConfigListener?.();
  }
}

export function syncPreviewConfig(): Promise<void> {
  if (syncInflight) return syncInflight;
  syncInflight = (async () => {
    try {
      const response = await fetch("./api/preview/config", {
        cache: "no-store",
      });
      if (!response.ok) return;
      const data = (await response.json()) as PreviewConfigResponse;
      applyConfigResponse(data);
    } catch {
      // Ignore transient network errors when refreshing preview metadata.
    } finally {
      syncInflight = null;
    }
  })();
  return syncInflight;
}

export function getSessionPorts(): SessionPortsResult {
  const current = app.current;
  if (!current) return { visible: [], other: [] };
  const session = store.session(current.sessionId);
  if (!session) return { visible: [], other: [] };
  const result = collectSessionPorts({
    session,
    portsByBlock: store.ports,
    currentWindowId: current.windowId,
    currentBlockId: current.blockId,
    excludedPorts: portlessProxyPorts,
    portlessByPort,
  });
  const isLocal = (item: ResolvedPort) =>
    !isRemoteBlock(store.findBlock(item.blockId)?.block, store.serverHostId);
  return {
    visible: result.visible.filter(isLocal),
    other: result.other.filter(isLocal),
  };
}

export const isCurrentPaneRemote = (): boolean =>
  isRemoteBlock(
    store.findBlock(app.current?.blockId ?? "")?.block,
    store.serverHostId,
  );

function findActivePreview(
  item: Pick<ResolvedPort, "port" | "portlessHost">,
): ActivePreviewItem | undefined {
  return activePreviews.find((active) =>
    item.portlessHost
      ? active.portlessHost === item.portlessHost
      : !active.portlessHost && active.port === item.port,
  );
}

export function formatPortMenuLabel(
  item: ResolvedPort,
  session: SessionEntry | undefined,
  activeItem?: ActivePreviewItem,
): string {
  const parts = [formatPortPrimaryLabel(item)];
  if (item.processName) parts.push(item.processName);
  let label = `${activeItem ? "● " : ""}${parts.join(" · ")}`;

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

function showPreviewFallbackDialog(label: string, url: string) {
  const root = $<HTMLDialogElement>("#dialog");
  if (root.open) root.close();
  root.replaceChildren(
    h(
      "div",
      { className: "dialog-card" },
      h("h2", {}, t(`プレビュー ${label}`, `Preview ${label}`)),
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

// Browsers allow a new tab only during the tap, before any await.
function openBlankTab(): Window | null {
  try {
    const popup = window.open("about:blank", "_blank");
    if (popup) popup.opener = null;
    return popup;
  } catch {
    return null;
  }
}

type PreviewRequest = {
  port: number;
  blockId?: string;
  label: string;
  path?: string;
  fallbackUrl?: string;
};

export function openPreviewPort(item: ResolvedPort): Promise<void> {
  return openPreviewInTab(openBlankTab(), {
    port: item.port,
    blockId: item.blockId,
    label: formatPortPrimaryLabel(item),
  });
}

export async function openLoopbackPreview(
  link: LoopbackLink,
  originalUrl: string,
): Promise<void> {
  const popup = openBlankTab();
  if (link.hostname.endsWith(".localhost")) await syncPreviewConfig();
  const port = loopbackLinkPort(link, portlessByPort.values());
  await openPreviewInTab(popup, {
    port,
    blockId: app.current?.blockId,
    label: `:${port}`,
    path: link.path,
    fallbackUrl: originalUrl,
  });
}

async function openPreviewInTab(
  popup: Window | null,
  request: PreviewRequest,
): Promise<void> {
  const abandonTab = () => {
    if (!popup || popup.closed) return;
    if (request.fallbackUrl) popup.location.replace(request.fallbackUrl);
    else popup.close();
  };

  try {
    const response = await fetch("./api/preview/select", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        port: request.port,
        blockId: request.blockId,
        sessionId: app.current?.sessionId,
        path: request.path,
      }),
    });
    const data = (await response
      .json()
      .catch(() => null)) as PreviewSelectResponse | null;
    if (!response.ok || !data?.ok || typeof data.url !== "string") {
      abandonTab();
      const reason =
        response.status === 503
          ? t("プレビューサーバーが使えません", "Preview server is unavailable")
          : response.status === 404
            ? t(
                `ポート :${request.port} は Rex で待ち受けていません`,
                `Port :${request.port} is not listening in Rex`,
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

    void syncPreviewConfig();

    if (popup && !popup.closed) {
      popup.location.replace(data.url);
      return;
    }
    const opened = window.open(data.url, "_blank", "noopener,noreferrer");
    if (opened) return;
    showPreviewFallbackDialog(request.label, data.url);
  } catch (error) {
    abandonTab();
    toast(
      t(
        `プレビューを開けません: ${errorText(error)}`,
        `Couldn't open preview: ${errorText(error)}`,
      ),
    );
  }
}

async function closePreviewPort(item: ActivePreviewItem): Promise<void> {
  const label = item.portlessName ?? `:${item.port}`;
  try {
    const response = await fetch("./api/preview/close", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ httpsPort: item.httpsPort, port: item.port }),
    });
    if (response.ok) {
      const data = (await response.json().catch(() => null)) as {
        active?: ActivePreviewItem[];
      } | null;
      if (Array.isArray(data?.active)) {
        activePreviews = data.active;
        configSignature = buildConfigSignature(
          activePreviews,
          portlessByPort,
          portlessProxyPorts,
        );
        previewConfigListener?.();
      } else {
        await syncPreviewConfig();
      }
      toast(t(`${label} の公開を停止しました`, `Stopped preview for ${label}`));
    }
  } catch (error) {
    toast(
      t(
        `公開の停止に失敗しました: ${errorText(error)}`,
        `Couldn't stop preview: ${errorText(error)}`,
      ),
    );
  }
}

async function closeAllPreviewPorts(): Promise<void> {
  const targets = [...activePreviews];
  for (const item of targets) {
    await fetch("./api/preview/close", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ httpsPort: item.httpsPort, port: item.port }),
    }).catch(() => null);
  }
  await syncPreviewConfig();
  toast(t("すべてのプレビューを停止しました", "Stopped all previews"));
}

async function refreshCurrentSessionPorts() {
  const sessionId = app.current?.sessionId;
  await Promise.all([
    store.refreshPortsForSession(sessionId),
    syncPreviewConfig(),
  ]);
  toast(t("ポート一覧を更新しました", "Refreshed listening ports"));
}

function buildPortMenuItems(
  ports: SessionPortsResult,
  session: SessionEntry | undefined,
  includeOther: boolean,
): MenuItem[] {
  const items: MenuItem[] = ports.visible.map((item) => ({
    label: formatPortMenuLabel(item, session, findActivePreview(item)),
    run: () => openPreviewPort(item),
  }));

  if (includeOther && ports.other.length > 0) {
    if (items.length > 0) items.push(null);
    for (const item of ports.other) {
      items.push({
        label: formatPortMenuLabel(item, session, findActivePreview(item)),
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

  if (activePreviews.length > 0) {
    items.push(null);
    if (activePreviews.length === 1) {
      const only = activePreviews[0]!;
      const label = only.portlessName ?? `:${only.port}`;
      items.push({
        label: t(`URL をコピー (${label})`, `Copy URL (${label})`),
        run: async () => {
          if (await writeClipboard(only.url))
            toast(t("URL をコピーしました", "Copied URL"));
        },
      });
      items.push({
        label: t(`公開を停止 (${label})`, `Stop preview (${label})`),
        danger: true,
        run: () => closePreviewPort(only),
      });
    } else {
      for (const act of activePreviews) {
        const label = act.portlessName ?? `:${act.port}`;
        items.push({
          label: t(`公開を停止 (${label})`, `Stop preview (${label})`),
          danger: true,
          run: () => closePreviewPort(act),
        });
      }
      items.push({
        label: t("すべて停止", "Stop all previews"),
        danger: true,
        run: () => closeAllPreviewPorts(),
      });
    }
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
  const singleOnly =
    ports.visible.length === 1 &&
    (activePreviews.length === 0 ||
      (activePreviews.length === 1 &&
        Boolean(findActivePreview(ports.visible[0]!))));
  if (singleOnly) {
    closeMenu();
    void openPreviewPort(ports.visible[0]!);
    return;
  }
  void syncPreviewConfig();
  toggleMenu(anchor, buildPortMenuItems(ports, session, false));
}

export async function openAllPortsMenu(anchor: HTMLElement): Promise<void> {
  await Promise.all([
    store.refreshPortsForSession(app.current?.sessionId),
    syncPreviewConfig(),
  ]);
  const session = app.current
    ? store.session(app.current.sessionId)
    : undefined;
  const ports = getSessionPorts();
  menu(anchor, buildPortMenuItems(ports, session, true));
}
