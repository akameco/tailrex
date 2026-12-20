import { describe, expect, test } from "bun:test";
import { paneWorkingDirectory } from "../web/src/core/working-directory";

describe("paneWorkingDirectory", () => {
  test("uses the foreground program's directory", () => {
    expect(
      paneWorkingDirectory({
        foreground: { pid: 2, name: "claude", cwd: "/repo" },
        child: { pid: 1, name: "zsh", cwd: "/home" },
      }),
    ).toBe("/repo");
  });

  test("falls back to the terminal's child when the foreground has none", () => {
    expect(
      paneWorkingDirectory({
        foreground: { pid: 2, name: "sudo" },
        child: { pid: 1, name: "zsh", cwd: "/home" },
      }),
    ).toBe("/home");
  });

  test("leaves the directory out when no process reports one", () => {
    expect(paneWorkingDirectory(null)).toBeUndefined();
    expect(
      paneWorkingDirectory({ foreground: { pid: 1, name: "login", cwd: "" } }),
    ).toBeUndefined();
  });
});
