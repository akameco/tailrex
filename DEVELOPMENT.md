# Development Guide

Bug reports are welcome via [GitHub Issues](https://github.com/akameco/tailrex/issues). Pull requests are not accepted (the Pull Requests tab is disabled) — if you want to customize or extend tailrex for your own use, please fork it under the MIT License. This guide documents how to build, run, test, and release tailrex from source.

## Prerequisites

- macOS with [Rex](https://superlogical.com)
- [Bun](https://bun.sh)
- [Tailscale](https://tailscale.com) (logged in on your Mac and devices)
- [Zig](https://ziglang.org) `0.17.0+` (CI uses `0.17.1`) — only required when rebuilding `vt/` into `rexvt.wasm`

## Building and installing from source

```sh
bun install
bun run build        # builds vt/ → wasm (when vt/ changed) and bundles web/ → dist/
bun run start        # run the server in the foreground against dist/
bun run dev          # build and run the server in the foreground
bun run fmt          # format with bun fmt's defaults
bun run check        # typecheck + lint + format check + unit/integration tests
```

To install your local checkout into `~/.tailrex/app/` and register the LaunchAgent (independent of where the repo is cloned; the clone can be moved or deleted afterwards):

```sh
bun run setup        # builds wasm if vt/ changed, installs to ~/.tailrex/app/ & ~/.tailrex/bin/tailrex
bun run doctor       # inspect Rex, installed bundle, LaunchAgent, server, and Tailscale
bun run uninstall    # stop LaunchAgent, turn off tailscale serve, remove ~/.tailrex/app/
```

Note: while developing locally, `bun run setup` updates the background LaunchAgent server in `~/.tailrex/app/`. For quick foreground iteration, use `bun run dev` (or `bun run start`) with a custom `TAILREX_PORT` so it does not collide with the LaunchAgent.

## Source map

| Path                       |                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------ |
| `vt/src/rexvt.c`           | Thin C wrapper over libghostty-vt: snapshot restore, cells for JS, reflow, formatter |
| `web/src/main.ts`          | App entry point and wiring                                                           |
| `web/src/rex.ts`           | Rex API client (control and data WebSockets)                                         |
| `web/src/terminal-view.ts` | One pane: stream, rendering, selection, zoom, readable view                          |
| `web/src/renderer.ts`      | Canvas renderer                                                                      |
| `web/src/core/`            | DOM-free logic (tested under `test/`)                                                |
| `web/src/ui/`              | UI components (dock, keybar, sidebar, file viewer, settings, gestures, selection)    |
| `server/server.ts`         | HTTP/WebSocket relay, routes, and upgrade watch                                      |
| `server/config.ts`         | `~/.tailrex/env` persistence and state dir resolution                                |
| `server/access.ts`         | Tailscale login allowlist and same-origin guards                                     |
| `server/housekeeping.ts`   | Expires uploads after 7 days, rotates `server.log`, keeps the state dir private      |
| `server/notify.ts`         | Watches for waiting panes, sends Web Push, takes answers                             |
| `server/notify-content.ts` | Formats notification titles, bodies, and terminal output snippets                    |
| `server/preview.ts`        | Multi-port dev-server preview reverse proxy                                          |
| `server/preview-ports.ts`  | Preview HTTPS port selection, persistence, and route eviction                        |
| `server/portless.ts`       | `portless` route reader for dev-server previews                                      |
| `server/tailscale.ts`      | `tailscale serve` CLI inspection, publish, and unpublish helpers                     |
| `server/theme.ts`          | Reads the Mac's Rex theme for UI and syntax-highlight syncing                        |
| `scripts/cli.ts`           | `tailrex` CLI (`setup`, `qr`, `update`, `doctor`, `restart`, `logs`, `uninstall`)    |
| `scripts/setup.ts`         | Source-checkout setup wrapper (`bun run setup`)                                      |
| `scripts/launchd.ts`       | LaunchAgent plist generation, install, restart, and uninstall helpers                |
| `scripts/qr.ts`            | Terminal QR code renderer for `tailrex setup` and `tailrex qr`                       |
| `scripts/release.ts`       | Release tarball, checksum, Formula generation, and local publish script              |

Rex documents its API at `/llms.txt` on its socket: `curl --unix-socket ~/Library/Application\ Support/rex/server.sock http://localhost/llms.txt`.

## Releasing

Bump `version` in `package.json` and commit it first: the release script stops when `--version` differs from it.

Build the release tarball (`release/tailrex-v<version>.tar.gz`), `SHA256SUMS.txt`, and `release/tailrex.rb` locally with:

```sh
bun run build:release -- --version 0.2.0
```

To test the Formula locally against a `file://` archive before publishing:

```sh
bun run build:release -- --version 0.2.0 --local-formula
brew install --build-from-source ./release/tailrex-local.rb
brew test tailrex
```

To publish a release directly from your Mac (runs `bun run check`, builds the tarball, pushes the git tag, creates/updates the GitHub Release via `gh`, and updates `Formula/tailrex.rb` in `akameco/homebrew-tap`):

```sh
bun run release:publish -- --version 0.2.0 --dry-run
bun run release:publish -- --version 0.2.0
```

`.github/workflows/release.yml` is configured with `workflow_dispatch` so local tag pushes do not automatically trigger GitHub Actions.

## Guidelines

- Keep runtime dependencies at zero (`package.json` uses `@types/bun` for development, and the `@fontsource/*` packages only as the source of the font files that the build copies into `dist/fonts/`). The Nerd Font icons have no `@fontsource` package, so `web/fonts/` holds that font.
- Express intent through clear symbol names, types, and tests rather than adding inline comments.
- Run `bun run fmt` and `bun run check` (`bun run typecheck`, `bun run lint`, `bun run fmt:check`, and `bun test`) before committing.
