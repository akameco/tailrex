import { errorText } from "./app";
import { $ } from "./dom";
import { lang, t } from "./i18n";
import { select } from "./navigation";
import { toast } from "./ui/overlay";

const pushSupported =
  "serviceWorker" in navigator &&
  "PushManager" in window &&
  location.protocol === "https:";
const toggle = () => $<HTMLInputElement>("#notify");

async function currentSubscription() {
  if (!pushSupported) return null;
  return (await navigator.serviceWorker.ready).pushManager.getSubscription();
}

async function postJson(path: string, body: unknown) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(String(response.status));
}

async function subscribe() {
  if ((await Notification.requestPermission()) !== "granted")
    return toast(
      t(
        "通知が許可されていません。ブラウザの設定で許可してください",
        "Notifications are blocked. Allow them in the browser's settings",
      ),
    );
  const { pushManager } = await navigator.serviceWorker.ready;
  const { publicKey } = await fetch("/api/push/key").then((response) =>
    response.json(),
  );
  const subscription =
    (await pushManager.getSubscription()) ??
    (await pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: Uint8Array.fromBase64(publicKey, {
        alphabet: "base64url",
      }),
    }));
  await postJson("/api/push/subscribe", { ...subscription.toJSON(), lang });
  await postJson("/api/push/test", { endpoint: subscription.endpoint });
  toast(t("通知をオンにしました", "Notifications on"));
}

async function unsubscribe() {
  const subscription = await currentSubscription();
  if (subscription) {
    await postJson("/api/push/unsubscribe", {
      endpoint: subscription.endpoint,
    }).catch(() => {});
    await subscription.unsubscribe();
  }
  toast(t("通知をオフにしました", "Notifications off"));
}

async function setNotify(on: boolean) {
  try {
    await (on ? subscribe() : unsubscribe());
  } catch (error) {
    toast(
      t(
        `通知の設定に失敗しました: ${errorText(error)}`,
        `Couldn't change notifications: ${errorText(error)}`,
      ),
    );
  }
  await renderNotify();
}

async function renderNotify() {
  $("#notify-row").hidden = !pushSupported;
  if (!pushSupported) return;
  const subscription = await currentSubscription().catch(() => null);
  toggle().checked =
    subscription !== null && Notification.permission === "granted";
}

type OpenPaneMessage = {
  type: "open";
  sessionId: string;
  windowId?: string;
  blockId?: string;
};
const isOpenPane = (data: unknown): data is OpenPaneMessage =>
  (data as OpenPaneMessage | null)?.type === "open" &&
  typeof (data as OpenPaneMessage).sessionId === "string";

export function setUpServiceWorker() {
  void renderNotify();
  if (!("serviceWorker" in navigator) || location.protocol !== "https:") return;
  navigator.serviceWorker
    .register("./sw.js", { type: "module" })
    .catch(() => {});
  navigator.serviceWorker.addEventListener("message", ({ data }) => {
    if (isOpenPane(data))
      select(data.sessionId, data.windowId, data.blockId, { focusOnMac: true });
  });
  toggle().addEventListener("change", () => void setNotify(toggle().checked));
}
