import { expect, test } from "bun:test";
import { fillPaths, parseSend } from "../web/src/core/embed-message";

test("a send message needs its type and text; files must be Files", () => {
  const file = new File(["x"], "shot.png");
  expect(
    parseSend({
      type: "tailrex:send",
      id: 1,
      text: "hi",
      files: [file],
      enter: true,
    }),
  ).toEqual({
    type: "tailrex:send",
    id: 1,
    text: "hi",
    files: [file],
    enter: true,
  });
  expect(parseSend({ type: "tailrex:send", text: "hi" })).toEqual({
    type: "tailrex:send",
    id: undefined,
    text: "hi",
    files: [],
    enter: false,
  });
  expect(
    parseSend({ type: "tailrex:send", text: "hi", files: ["/etc/passwd"] }),
  ).toBeNull();
  expect(parseSend({ type: "other", text: "hi" })).toBeNull();
  expect(parseSend({ type: "tailrex:send" })).toBeNull();
  expect(parseSend(null)).toBeNull();
});

test("{{paths}} becomes the shell-quoted paths", () => {
  expect(
    fillPaths("look at {{paths}}", ["/a/shot.png", "/a/my shot.png"]),
  ).toBe("look at /a/shot.png '/a/my shot.png'");
  expect(fillPaths("no files", [])).toBe("no files");
});
