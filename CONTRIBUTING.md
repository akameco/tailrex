# Contributing

Contributions are welcome. Keep changes focused, minimal, and backed by tests.

## Development

```sh
bun install
bun run build
bun run check
```

## Guidelines

- Keep runtime dependencies at zero (`package.json` uses `@types/bun` for development only).
- Express intent through clear symbol names, types, and tests rather than adding inline comments.
- Run `bun run check` (`bun check`, `bun check -p web/sw`, and `bun test`) before opening a pull request.
