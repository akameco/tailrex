<p align="center">
  <img src="web/icon.svg" width="112" height="112" alt="">
</p>

<h1 align="center">rex-web</h1>

<p align="center">
  Your Mac's <a href="https://superlogical.com">Rex</a> terminal sessions, on your phone.<br>
  Answer Claude Code from a notification, read long output, send a screenshot — over Tailscale, nothing exposed to the internet.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT"></a>
  <a href="README.ja.md">日本語</a>
</p>

<p align="center">
  <img src="docs/terminal.png" width="260" alt="A Rex session on a phone, with the key bar">
  <img src="docs/search.png" width="260" alt="Searching the scrollback">
  <img src="docs/snippets.png" width="260" alt="Snippets sent with one tap">
</p>

> An unofficial companion for Rex. The UI follows your browser's language (English or Japanese) and can be switched in the sidebar settings.

## Why

You start Claude Code (or a build, or a deploy) on your Mac and walk away. It stops to ask "may I run this?" and waits for you. rex-web tells your phone, lets you say yes from the notification, and gives you the real terminal — not a screenshot, not a chat summary — when you want to look.

It is the same Rex session: the Mac keeps running everything, and the phone is one more window into it.

## Features

**Know when something needs you**
- Web Push when a pane starts waiting for input or finishes, sent only while you are away from the Mac
- **Allow / Deny** right in the notification for Claude Code permission prompts. The server checks the prompt is still the same one before typing the answer
- The session list has a bottom glass bar with **Settings (`⚙`)**, **Search (`🔍`)**, **New session (`＋`)**, and **List by status (`👁`)** with an attention dot when any pane is blocked or errored

**A terminal that works on a phone**
- Rendered by [libghostty-vt](https://github.com/ghostty-org/ghostty) compiled to WebAssembly: colors, wide characters, alternate screen, mouse reporting, exactly like the Mac
- Key bar with keyboard toggle, Esc, Tab, Ctrl, Alt, Shift, arrows, and Enter; collapses to 1 compact row until the soft keyboard or IME is open
- Taps are clicks for programs that read the mouse (Claude Code's buttons, vim, less)
- Pinch to zoom, drawn sharp at every size
- **Readable view**: re-wraps the output to the phone's width without resizing the Mac's terminal
- Or **fit**: the pane takes the phone's size, and gives it back to the Mac the moment you touch the Mac again
- **Jump to bottom** (`↓`) button appears while scrolled back

**Read and copy**
- Long press opens the scrollback as plain text: native selection, copy, search, and clickable URL links. "Select text…" in the menu opens it too
- In programs that read mouse drags, such as Claude Code, long press and then move your finger to select inside the program. The program copies the original text without its display line breaks, and it lands in this device's clipboard (OSC 52, below). Drag the handles at either end to adjust the range afterwards
- Tap a URL (or `Cmd/Ctrl + click` on desktop) to open or copy it; double tap selects a word and triple tap selects a logical line. A selection is copied to the device's clipboard as soon as it is made, with wrapped URLs copied as one line
- Text copied by programs such as Claude Code, vim, or tmux (OSC 52) lands in this device's clipboard too, even when the selection was made on the Mac. If the page isn't in front, the copy happens the next time you come back and touch it

**Send things to the Mac**
- Attach icon or Android's share sheet: photos, screenshots, and files go to `/tmp/rex-web` and their paths are typed into the terminal. In AI CLI panes (Claude Code, Codex, Antigravity, etc.), logs and text files are pasted inline and images are pasted one path at a time so the CLI attaches them directly without permission prompts
- Snippets icon: `/clear`, `continue`, `git status`… sent with Enter in one tap; add or remove your own
- Text keys (`/` `-` to start): long press to change what they type, without Enter; leave it empty to restore

**Manage sessions**
- On mobile, navigate between the card-based session list and the active terminal with a two-layer transition synced to your phone's back gesture; switch split panes from the icon-only bottom pill dock and open the floating tab switcher pill from the tab button beside it, with live tool icons (Claude Code, Antigravity, Codex, Vercel, shells, and more) from Rex
- Create, rename, reorder and close sessions and tabs; split and close panes
- Installable PWA that offers updates when you rebuild

## Quick start

First, start Rex on your Mac, and install [Tailscale](https://tailscale.com) on the Mac and on your phone, logged in to the same account.

Then ask Claude Code or another agent to "set up https://github.com/akameco/rex-web on this Mac", and it will run these steps:

```sh
brew install bun   # if bun is missing
git clone https://github.com/akameco/rex-web && cd rex-web
bun run setup
```

`bun run setup` installs zig with Homebrew if it's missing, builds the app, keeps the server running with a LaunchAgent, publishes it on your tailnet with `tailscale serve`, and prints the URL. The first build downloads Ghostty's source and takes a few minutes.

Open the URL in Chrome on your phone and choose **Add to Home screen** from the menu. This step happens on the phone, so you do it yourself, not the agent.

To check your installation at any time: `bun run doctor`. To remove it: `bun run uninstall`.

## How it works

```
Phone (PWA)
   │  https://<mac>.<tailnet>.ts.net:7443     tailscale serve: tailnet only, TLS
   ▼
server/server.ts on 127.0.0.1:7298 (bun)
   ├─ the app (dist/)
   ├─ /api/control, /api/data  →  Rex's Unix socket (WebSocket relay)
   ├─ /api/push/*               →  Web Push for waiting panes
   └─ /api/upload               →  /tmp/rex-web
```

The browser restores each pane from Rex's Ghostty snapshot, then feeds the live byte stream into libghostty-vt and draws the screen on a canvas. Programs report their state (working, blocked, done) to Rex with OSC 7501; Claude Code does this on its own.

## Security

rex-web gives whoever can open it a shell on your Mac, so it is locked down by default:

- The server listens on `127.0.0.1` only. `tailscale serve` makes it reachable inside your tailnet over HTTPS, never from the internet (that would be `tailscale funnel` — don't).
- Requests through Tailscale must arrive over loopback and carry an allowed `Tailscale-User-Login` header: by default, the Mac's own Tailscale user. Set `REX_WEB_ALLOWED_LOGINS` (comma-separated) to change it.
- WebSockets and every state-changing request must come from the app's own origin (matching `Host` and HTTPS protocol when behind `tailscale serve`), so other sites can't drive your terminal. Static responses enforce strict Content-Security-Policy, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `frame-ancestors 'self'` (`X-Frame-Options: SAMEORIGIN`). The one exception for framing is origins you list in `REX_WEB_FRAME_ORIGINS`: they can frame it and type into the current pane, so list only pages you trust, such as your own extension.
- Notification answers use a one-time token, expire after 30 minutes, and are refused if the prompt has changed.
- Push messages are end-to-end encrypted to your phone; the push service can't read them. The VAPID key and push subscriptions live in `.rex-web/` with mode `0600` unless you set `REX_WEB_VAPID_PUBLIC_KEY` / `REX_WEB_VAPID_PRIVATE_KEY`.

## Configuration

| Variable | Default | |
| --- | --- | --- |
| `REX_WEB_PORT` | `7298` | Local port |
| `REX_WEB_HTTPS_PORT` | `7443` | Port for `tailscale serve` (setup only) |
| `REX_WEB_ALLOWED_LOGINS` | the Mac's Tailscale login | Who may connect |
| `REX_WEB_PUSH_MAC_IDLE_SECS` | `60` | Don't notify if the Mac was used more recently than this |
| `REX_WEB_UPLOAD_DIR` | `/tmp/rex-web` | Where uploads go |
| `REX_WEB_UPLOAD_MAX_MB` | `100` | Largest upload |
| `REX_WEB_FRAME_ORIGINS` | (none) | Comma-separated origins that may frame the app and send it text and files with `postMessage`, such as `chrome-extension://<id>` for a side panel |

## Development

```sh
bun install
bun run build        # zig build of vt/ → wasm, then bundle web/ into dist/
bun run start        # run the server in the foreground
bun run check        # typecheck + unit/integration tests
bun run doctor       # inspect local Rex, wasm, LaunchAgent, server, and Tailscale
```

| Path | |
| --- | --- |
| `vt/src/rexvt.c` | Thin C wrapper over libghostty-vt: snapshot restore, cells for JS, reflow, formatter |
| `web/src/rex.ts` | Rex API client (control and data WebSockets) |
| `web/src/terminal-view.ts` | One pane: stream, rendering, selection, zoom, readable view |
| `web/src/renderer.ts` | Canvas renderer |
| `web/src/main.ts` | The app |
| `server/server.ts` | Relay, auth, static files |
| `server/notify.ts` | Watches for waiting panes, sends Web Push, takes answers |

Rex documents its API at `/llms.txt` on its socket: `curl --unix-socket ~/Library/Application\ Support/rex/server.sock http://localhost/llms.txt`.

## Notes

- When **Show the chosen tab on the Mac too** is enabled, selecting a tab or pane also switches the active tab in Rex on your Mac.
- Ghostty's snapshot format does not yet guarantee cross-version compatibility. If rendering breaks after updating Rex, update the `ghostty` dependency in `vt/build.zig.zon` to match Rex's version and run `bun run build`.

## Credits

Terminal emulation by [Ghostty](https://github.com/ghostty-org/ghostty)'s libghostty-vt (MIT, see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)). Rex is made by Superlogical; this project is not affiliated with it.

## License

[MIT](LICENSE)
