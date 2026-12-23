import {
  HTML_PREVIEW_READY,
  HTML_PREVIEW_SANDBOX,
} from "../web/src/core/html-preview";
import { NO_STORE } from "./http";

// The app's policy blocks inline scripts, and a srcdoc or blob: frame inherits
// it, so the preview needs its own response. The sandbox gives it an opaque
// origin: its scripts run but cannot read the app or open the Rex relay.
const FRAME_DOCUMENT = `<!doctype html>
<meta charset="utf-8">
<script>
addEventListener("message", (event) => {
  if (event.source !== parent || typeof event.data !== "string") return;
  document.open();
  document.write(event.data);
  document.close();
}, { once: true });
parent.postMessage(${JSON.stringify(HTML_PREVIEW_READY)}, "*");
</script>
`;

export function htmlPreviewFrame(frameOrigins: readonly string[] = []) {
  const csp = [
    `sandbox ${HTML_PREVIEW_SANDBOX}`,
    "default-src https: data: blob: 'unsafe-inline' 'unsafe-eval'",
    "object-src 'none'",
    ["frame-ancestors 'self'", ...frameOrigins].join(" "),
  ].join("; ");
  return new Response(FRAME_DOCUMENT, {
    headers: {
      ...NO_STORE,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": csp,
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}
