<p align="center">
  <img src="web/icon.svg" width="112" height="112" alt="">
</p>

<h1 align="center">tailrex</h1>

<p align="center">
  Use your Mac's <a href="https://superlogical.com">Rex</a> sessions from your phone or tablet's browser.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT"></a>
  <a href="README.ja.md">日本語</a>
</p>

https://github.com/user-attachments/assets/e19bbe47-ab38-4e2c-a193-f7921c7b9573

Open and control sessions, tabs, and panes running in Rex on your Mac from your phone or tablet (Android, iPhone, or iPad). Terminal rendering uses Ghostty's libghostty-vt, so Claude Code and vim look the same as on your Mac. No native app is needed — add it to your home screen to use it like an app.

Your Mac and phone connect over Tailscale. The server is only published inside your tailnet and is never exposed to the internet.

This is an unofficial companion for Rex. The UI follows your browser's language (English or Japanese) and can also be switched manually in settings.

<p align="center">
  <img src="docs/terminal.png" width="240" alt="A Claude Code session in Rex on a phone, with the bottom dock and key bar">
  <img src="docs/snippets.png" width="240" alt="Shortcuts sheet for sending frequent commands with one tap">
  <img src="docs/sidebar.png" width="240" alt="Session list highlighting a pane waiting for permission">
</p>

## Setup

First, start Rex on your Mac, and install [Tailscale](https://tailscale.com) on your Mac and phone logged in to the same account.

Then paste this into Claude Code, Codex, Antigravity, or another agent:

```
Set up https://github.com/akameco/tailrex on this Mac
```

The agent runs these steps:

```sh
brew install akameco/tap/tailrex
tailrex setup
```

`tailrex setup` keeps the server running with a LaunchAgent, publishes it on your tailnet with `tailscale serve`, and prints the URL along with a QR code (pass `--no-qr` to hide the QR code, or `--no-serve` to skip publishing via Tailscale). Because Homebrew installs a prebuilt bundle, setup takes only a few seconds.

On your phone, scan the QR code or open the printed URL:

- **Android (Chrome)**: Menu → **Add to Home screen**
- **iPhone / iPad (Safari)**: Share → **Add to Home Screen**

On your first visit from a phone or tablet, the app also shows an in-app install guide. This step happens on your device, so you do it yourself, not the agent.

### Updating and management

```sh
brew upgrade tailrex   # or tailrex update
tailrex qr             # show the tailnet URL and QR code again
tailrex doctor         # check installation, health, and tailscale serve
tailrex restart        # restart the server
tailrex logs -f        # follow server logs
tailrex uninstall      # stop the LaunchAgent and tailscale serve (keeps ~/.tailrex/)
```

When `brew upgrade tailrex` (or Homebrew auto-update) installs a new version, the running server automatically switches over within a minute. Run `tailrex restart` to apply it right away.

## Features

- Render Claude Code and vim the same as on your Mac with libghostty-vt, synced with your Mac's Rex theme and bundled monospace fonts (JetBrains Mono, Fira Code, IBM Plex Mono, Geist Mono)
- Bottom key bar (Esc, Ctrl, arrows, swipe for more keys), one-tap shortcuts (snippets), live inline IME composition preview, and tap-to-focus keyboard input
- Pinch to zoom, re-wrap output to fit your screen width, and optional fit-to-screen sizing that yields while your Mac is in use
- Switch, create, split, reorder, and close sessions, tabs, and panes, with search, status-grouped list, and one-tap jump to waiting panes
- Select and copy text directly on the terminal, open URLs, and tap file paths to view syntax-highlighted text or images (synced with Rex's theme colors) with share and save actions
- Send photos and files to your Mac
- Receive Web Push notifications when a pane starts waiting for input, reply directly from the notification, and suppress alerts while your Mac is active
- Preview multiple local dev servers running inside your sessions simultaneously over dedicated Tailscale HTTPS ports (with `portless` integration)

## How it works

```
Phone / Tablet (PWA / Browser)
   │  https://<mac>.<tailnet>.ts.net:7443     tailscale serve (tailnet only, TLS)
   ▼
tailrex server (127.0.0.1:7298, bun)
   ├─ the app (dist/)
   ├─ /api/control, /api/data  →  WebSocket relay to Rex's Unix socket
   ├─ /api/push/*               →  Web Push notifications and prompt answers
   ├─ /api/preview/*            →  dev-server preview config, selection, and close
   └─ /api/upload               →  /tmp/tailrex

   │  https://<mac>.<tailnet>.ts.net:<port>   tailscale serve (separate origin, TLS)
   ▼
tailrex preview proxy (127.0.0.1:7299, bun)  →  listening dev servers in Rex
```

The browser restores each pane from Rex's Ghostty snapshot, then feeds the live byte stream into libghostty-vt to draw on a canvas. For dev-server previews, the proxy publishes each selected local server on its own separate-origin `tailscale serve` HTTPS port (using the target port, fallback `7444`, or `7450–7999` for `portless` routes).

## Security

Anyone who can open tailrex gets a shell on your Mac, so access is locked down by default:

- The server listens on `127.0.0.1` only. `tailscale serve` exposes it over HTTPS inside your tailnet, never to the internet (do not use `tailscale funnel`).
- Connections via Tailscale are accepted only from allowed `Tailscale-User-Login` accounts — by default, the Mac's own Tailscale user. Set `TAILREX_ALLOWED_LOGINS` (comma-separated) to change it.
- WebSockets and state-changing requests are accepted only from the app's own origin; other websites cannot drive your terminal.
- Static files send strict Content-Security-Policy, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `frame-ancestors 'self'`. Only origins listed in `TAILREX_FRAME_ORIGINS` may frame the app and send input into the active pane, so list only pages you trust (such as your own side-panel extension).
- Notification action buttons use one-time tokens that expire after 30 minutes and refuse to act if the prompt has changed.
- Push notification payloads are end-to-end encrypted to your phone so the push service cannot read them. VAPID keys and push subscriptions are stored in `~/.tailrex/` with mode `0600` unless `TAILREX_VAPID_PUBLIC_KEY` and `TAILREX_VAPID_PRIVATE_KEY` are set.

## Configuration

Passing `TAILREX_*` environment variables when running `tailrex setup` saves them to `~/.tailrex/env` (mode `0600`) so they persist across upgrades and restarts. If you edit `~/.tailrex/env` directly, run `tailrex restart` to apply changes.

| Variable                     | Default               | Description                                                                                                              |
| ---------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `TAILREX_PORT`               | `7298`                | Local listening port                                                                                                     |
| `TAILREX_HTTPS_PORT`         | `7443`                | Port for `tailscale serve` (used during setup)                                                                           |
| `TAILREX_PREVIEW_PORT`       | `7299`                | Local listening port for the dev-server preview proxy                                                                    |
| `TAILREX_PREVIEW_HTTPS_PORT` | `7444`                | Default/fallback `tailscale serve` HTTPS port for the dev-server preview proxy (used during setup and port selection)    |
| `TAILREX_PREVIEW_MAX_PORTS`  | `8`                   | Maximum number of concurrent dev-server previews                                                                         |
| `TAILREX_ALLOWED_LOGINS`     | Mac's Tailscale login | Comma-separated allowed Tailscale logins                                                                                 |
| `TAILREX_PUSH_MAC_IDLE_SECS` | `60`                  | Suppress push notifications if the Mac was active within this many seconds                                               |
| `TAILREX_UPLOAD_DIR`         | `/tmp/tailrex`        | Directory where uploaded files are saved                                                                                 |
| `TAILREX_UPLOAD_MAX_MB`      | `100`                 | Maximum upload size in MiB                                                                                               |
| `TAILREX_FRAME_ORIGINS`      | (none)                | Comma-separated origins allowed to frame the app and send text/files via `postMessage` (e.g., `chrome-extension://<ID>`) |

## Notes

- When **Show the chosen tab on the Mac too** is enabled in settings, selecting a tab or pane on your phone also switches the active tab in Rex on your Mac.
- Ghostty's snapshot format does not yet guarantee cross-version compatibility. If rendering breaks after updating Rex, upgrade to a tailrex release built against the matching `ghostty` version in `vt/build.zig.zon`.

## Development and Forking

Bug reports are welcome via [GitHub Issues](https://github.com/akameco/tailrex/issues). Pull requests are not accepted (the Pull Requests tab is disabled) — if you want to customize or extend tailrex for your own workflow, feel free to fork it under the MIT License.

Instructions for building from source, running tests, and exploring the codebase are in [DEVELOPMENT.md](DEVELOPMENT.md).

If tailrex is useful to you, a star on GitHub is always appreciated!

## Credits

Terminal emulation uses [Ghostty](https://github.com/ghostty-org/ghostty)'s libghostty-vt (MIT, see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)). Rex is made by Superlogical, and Tailscale is a trademark of Tailscale Inc.; this project is not affiliated with either.

## License

[MIT](LICENSE)
