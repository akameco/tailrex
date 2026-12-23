import { describe, expect, test } from "bun:test";
import {
  loopbackLinkPort,
  parseLoopbackLink,
  showsDestination,
} from "../web/src/core/loopback-link";

describe("parseLoopbackLink", () => {
  test("keeps the port, path, query and hash of a loopback URL", () => {
    expect(parseLoopbackLink("http://127.0.0.1:18800/")).toEqual({
      hostname: "127.0.0.1",
      port: 18800,
      path: "/",
    });
    expect(parseLoopbackLink("http://localhost:3000/a?b=1#c")).toEqual({
      hostname: "localhost",
      port: 3000,
      path: "/a?b=1#c",
    });
  });

  test("accepts IPv6, wildcard and .localhost hosts, and default ports", () => {
    expect(parseLoopbackLink("http://[::1]:5173")?.port).toBe(5173);
    expect(parseLoopbackLink("http://0.0.0.0:8000")?.port).toBe(8000);
    expect(parseLoopbackLink("http://localhost")?.port).toBe(80);
    expect(parseLoopbackLink("https://app.localhost")?.port).toBe(443);
  });

  test("ignores other hosts and schemes", () => {
    expect(parseLoopbackLink("https://example.com:3000/")).toBeNull();
    expect(parseLoopbackLink("http://127.0.0.1.example.com/")).toBeNull();
    expect(parseLoopbackLink("http://localhost.example.com/")).toBeNull();
    expect(parseLoopbackLink("ftp://localhost/")).toBeNull();
  });
});

describe("showsDestination", () => {
  const url = "http://localhost:3000/admin?x=1";

  test("accepts the URL itself, wrapped or without its scheme", () => {
    expect(showsDestination(url, url)).toBe(true);
    expect(showsDestination("http://localhost:3000/ad\n  min?x=1", url)).toBe(
      true,
    );
    expect(showsDestination("localhost:3000/admin?x=1", url)).toBe(true);
    expect(
      showsDestination("http://127.0.0.1:18800", "http://127.0.0.1:18800/"),
    ).toBe(true);
  });

  test("rejects a label or a different URL", () => {
    expect(showsDestination("Open preview", url)).toBe(false);
    expect(showsDestination("http://localhost:3000/", url)).toBe(false);
    expect(showsDestination("https://example.com/", url)).toBe(false);
    expect(showsDestination("", url)).toBe(false);
  });
});

test("loopbackLinkPort uses the portless route for a named host", () => {
  const routes = [{ hostname: "app.localhost", port: 4321 }];
  const named = parseLoopbackLink("http://app.localhost:1355/")!;
  const plain = parseLoopbackLink("http://localhost:3000/")!;
  expect(loopbackLinkPort(named, routes)).toBe(4321);
  expect(loopbackLinkPort(plain, routes)).toBe(3000);
});
