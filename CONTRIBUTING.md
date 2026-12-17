# Contributing

Contributions are welcome. Keep changes focused, minimal, and backed by tests.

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

## Guidelines

- Keep runtime dependencies at zero (`package.json` uses `@types/bun` for development only).
- Express intent through clear symbol names, types, and tests rather than adding inline comments.
- Run `bun run check` (`bun check`, `bun check -p web/sw`, and `bun test`) before opening a pull request.
