<p align="center">
  <img src="web/icon.svg" width="112" height="112" alt="">
</p>

<h1 align="center">tailrex</h1>

<p align="center">
  Use your Mac's <a href="https://superlogical.com">Rex</a> sessions from your Android phone's browser.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT"></a>
  <a href="README.ja.md">日本語</a>
</p>

<p align="center">
  <img src="docs/terminal.png" width="260" alt="A Rex session on a phone, with the key bar">
  <img src="docs/snippets.png" width="260" alt="Snippets sent with one tap">
</p>

Open and control sessions, tabs, and panes running in Rex on your Mac from your phone's browser. Terminal rendering uses Ghostty's libghostty-vt, so Claude Code and vim look the same as on your Mac. No phone app is needed — add it to your home screen to use it like a native app.

Your Mac and phone connect over Tailscale. The server is only published inside your tailnet and is never exposed to the internet.

This is an unofficial companion for Rex. The UI follows your browser's language (English or Japanese).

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

`tailrex setup` keeps the server running with a LaunchAgent, publishes it on your tailnet with `tailscale serve`, and prints the URL. Because Homebrew installs a prebuilt bundle, setup takes only a few seconds.

Open the printed URL in Chrome on your phone and choose **Add to Home screen** from the menu. This step happens on your phone, so you do it yourself, not the agent.

### Updating and management

```sh
brew upgrade tailrex   # or tailrex update
tailrex doctor         # check installation and health
tailrex restart        # restart the server
tailrex logs -f        # follow server logs
tailrex uninstall      # stop the LaunchAgent and tailscale serve (keeps ~/.tailrex/)
```

When `brew upgrade tailrex` (or Homebrew auto-update) installs a new version, the running server automatically switches over within a minute. Run `tailrex restart` to apply it right away.

## Features

- Use Claude Code and vim with the same rendering as on your Mac
- Tap Esc, Ctrl, arrow keys, and snippets from the key bar at the bottom
- Pinch to zoom, or re-wrap output to fit your phone's width
- Switch, create, reorder, and close sessions, tabs, and panes
- Select and copy text directly on the terminal, and open clickable URLs
- Tap file paths in terminal output to view images/text and save files from your Mac
- Send photos and files to your Mac
- Send frequent commands with one tap
- Get Web Push notifications when a pane starts waiting for input
- Open local dev servers running inside your session on your phone via a dedicated Tailscale HTTPS preview port

## How it works

```
Phone (PWA / Browser)
   │  https://<mac>.<tailnet>.ts.net:7443     tailscale serve (tailnet only, TLS)
   ▼
tailrex server (127.0.0.1:7298, bun)
   ├─ the app (dist/)
   ├─ /api/control, /api/data  →  WebSocket relay to Rex's Unix socket
   ├─ /api/push/*               →  Web Push for waiting panes
   ├─ /api/preview/select       →  allowlisted dev-server preview target selection
   └─ /api/upload               →  /tmp/tailrex

   │  https://<mac>.<tailnet>.ts.net:7444     tailscale serve (separate origin)
   ▼
tailrex preview proxy (127.0.0.1:7299, bun)  →  listening dev server in Rex
```

The browser restores each pane from Rex's Ghostty snapshot, then feeds the live byte stream into libghostty-vt to draw on a canvas.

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
| `TAILREX_PREVIEW_HTTPS_PORT` | `7444`                | `tailscale serve` HTTPS port for the dev-server preview proxy (used during setup and URL generation)                     |
| `TAILREX_ALLOWED_LOGINS`     | Mac's Tailscale login | Comma-separated allowed Tailscale logins                                                                                 |
| `TAILREX_PUSH_MAC_IDLE_SECS` | `60`                  | Suppress push notifications if the Mac was active within this many seconds                                               |
| `TAILREX_UPLOAD_DIR`         | `/tmp/tailrex`        | Directory where uploaded files are saved                                                                                 |
| `TAILREX_UPLOAD_MAX_MB`      | `100`                 | Maximum upload size in MiB                                                                                               |
| `TAILREX_FRAME_ORIGINS`      | (none)                | Comma-separated origins allowed to frame the app and send text/files via `postMessage` (e.g., `chrome-extension://<ID>`) |

## Notes

- When **Show the chosen tab on the Mac too** is enabled in settings, selecting a tab or pane on your phone also switches the active tab in Rex on your Mac.
- Ghostty's snapshot format does not yet guarantee cross-version compatibility. If rendering breaks after updating Rex, upgrade to a tailrex release built against the matching `ghostty` version in `vt/build.zig.zon`.

## Development

Instructions for setting up from source, building, running tests, and exploring the codebase are in [CONTRIBUTING.md](CONTRIBUTING.md).

## Credits

Terminal emulation uses [Ghostty](https://github.com/ghostty-org/ghostty)'s libghostty-vt (MIT, see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)). Rex is made by Superlogical, and Tailscale is a trademark of Tailscale Inc.; this project is not affiliated with either.

## License

[MIT](LICENSE)
