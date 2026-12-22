# AGENTS.md

Commands, source map, and release steps: [CONTRIBUTING.md](CONTRIBUTING.md).

- Change code only in a non-primary git worktree; the primary `main` checkout builds the running server. In a new worktree, run `bun install --frozen-lockfile` and `bun run build` before running the app or browser validation.
- Put logic that needs no DOM in `web/src/core/` and test it under `test/`.
- Write user-facing strings as `t("日本語", "English")` (`web/src/i18n.ts`).
- On mobile, the user touches only the bottom of the screen: put controls in the bottom bar or a bottom sheet, and open dialogs and menus from the bottom. Ask before replacing UI that mirrors the Rex app.
- A polling interval or heartbeat trades battery for detection delay: name what it detects before changing it.
- Carry intent in the code instead of comments: precise variable and function names, small extracted functions, straightforward control flow, and tests that state the behavior. Comment only a reason none of these can show.
- Change `README.md` / `README.ja.md` only when asked; propose README lines in your report.
- Before reporting a code change complete, run `bun run fmt` and `bun run check`. Report any command that could not be run or did not pass.
