import { describe, expect, test } from "bun:test";
import type { SessionView, WindowView } from "../web/src/core/model";
import {
  lastTabPane,
  paneWorkingDirectory,
} from "../web/src/core/working-directory";

function sessionWith(windows: WindowView[]): SessionView {
  return { revision: 1, session_id: "s", label: "s", windows };
}

function tabWithPanes(
  window_id: string,
  blockIds: string[],
  focused?: string,
): WindowView {
  return {
    window_id,
    ...(focused && { focused_block_id: focused }),
    layers: [
      {
        layer_id: "l",
        kind: "tiled",
        blocks: blockIds.map((block_id) => ({ block_id })),
      },
    ],
  };
}

describe("lastTabPane", () => {
  test("picks the focused pane of the bottom tab", () => {
    expect(
      lastTabPane(
        sessionWith([
          tabWithPanes("w1", ["a"], "a"),
          tabWithPanes("w2", ["b", "c"], "c"),
        ]),
      ),
    ).toEqual({ windowId: "w2", blockId: "c" });
  });

  test("falls back to the first pane when the bottom tab has no focus", () => {
    expect(lastTabPane(sessionWith([tabWithPanes("w1", ["b", "c"])]))).toEqual({
      windowId: "w1",
      blockId: "b",
    });
  });

  test("has no pane when the session has no tabs", () => {
    expect(lastTabPane(sessionWith([]))).toBeUndefined();
    expect(lastTabPane(sessionWith([tabWithPanes("w1", [])]))).toBeUndefined();
    expect(lastTabPane(null)).toBeUndefined();
  });
});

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
