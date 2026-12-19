# Contributing

Contributions are welcome. Keep changes focused, minimal, and backed by tests.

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
| `web/src/rex.ts`           | Rex API client (control and data WebSockets)                                         |
| `web/src/terminal-view.ts` | One pane: stream, rendering, selection, zoom, readable view                          |
| `web/src/renderer.ts`      | Canvas renderer                                                                      |
| `web/src/main.ts`          | The app                                                                              |
| `server/server.ts`         | Relay, auth, static files, upgrade watch                                             |
| `server/config.ts`         | `~/.tailrex/env` persistence and state dir resolution                                |
| `server/notify.ts`         | Watches for waiting panes, sends Web Push, takes answers                             |
| `server/notify-content.ts` | Formats notification titles, bodies, and terminal output snippets                    |
| `scripts/cli.ts`           | `tailrex` CLI (`setup`, `update`, `doctor`, `restart`, `logs`, `uninstall`)          |
| `scripts/setup.ts`         | Source-checkout setup wrapper (`bun run setup`)                                      |

Rex documents its API at `/llms.txt` on its socket: `curl --unix-socket ~/Library/Application\ Support/rex/server.sock http://localhost/llms.txt`.

## Releasing

Build the release tarball (`release/tailrex-v<version>.tar.gz`), `SHA256SUMS.txt`, and `release/tailrex.rb` locally with:

```sh
bun run build:release -- --version 0.1.0
```

To test the Formula locally against a `file://` archive before publishing:

```sh
bun run build:release -- --version 0.1.0 --local-formula
brew install --build-from-source ./release/tailrex-local.rb
brew test tailrex
```

To publish a release directly from your Mac (runs `bun run check`, builds the tarball, pushes the git tag, creates/updates the GitHub Release via `gh`, and updates `Formula/tailrex.rb` in `akameco/homebrew-tap`):

```sh
bun run release:publish -- --version 0.1.0 --dry-run
bun run release:publish -- --version 0.1.0
```

`.github/workflows/release.yml` is configured with `workflow_dispatch` so local tag pushes do not automatically trigger GitHub Actions.

## Guidelines

- Keep runtime dependencies at zero (`package.json` uses `@types/bun` for development, and the `@fontsource/*` packages only as the source of the font files that the build copies into `dist/fonts/`).
- Express intent through clear symbol names, types, and tests rather than adding inline comments.
- Run `bun run fmt` and `bun run check` (`bun check`, `bun check -p web/sw`, `bun lint`, `bun fmt --check`, and `bun test`) before opening a pull request.
