import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createPortlessReader,
  parsePortlessRoutes,
  readPortlessSnapshot,
  resolvePortlessStateDirs,
  stripLocalhostSuffix,
} from "../server/portless";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "tailrex-portless-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("portless reader", () => {
  test("stripLocalhostSuffix normalizes case, trailing dot, and .localhost suffix", () => {
    expect(stripLocalhostSuffix("MyApp.Localhost.")).toBe("myapp");
    expect(stripLocalhostSuffix("api.myapp.localhost")).toBe("api.myapp");
    expect(stripLocalhostSuffix("custom.local")).toBe("custom.local");
  });

  test("parsePortlessRoutes filters retired/invalid entries and prefers newer registeredAt", () => {
    const routes = parsePortlessRoutes([
      { hostname: "old.localhost", port: 4100, registeredAt: 100 },
      { hostname: "OLD.localhost.", port: 4200, registeredAt: 200 },
      { hostname: "retired.localhost", port: 4300, retired: true },
      { hostname: "badport.localhost", port: 70000 },
      { hostname: "", port: 4400 },
      { hostname: "api.myapp.localhost", port: 4500, pid: 123 },
      null,
    ]);

    expect(routes).toEqual([
      {
        hostname: "old.localhost",
        displayName: "old",
        port: 4200,
        registeredAt: 200,
      },
      {
        hostname: "api.myapp.localhost",
        displayName: "api.myapp",
        port: 4500,
        pid: 123,
      },
    ]);
  });

  test("resolvePortlessStateDirs honors PORTLESS_STATE_DIR and falls back to home + /tmp", () => {
    expect(
      resolvePortlessStateDirs(
        { PORTLESS_STATE_DIR: "/custom/portless" },
        "/home/u",
      ),
    ).toEqual(["/custom/portless"]);
    expect(resolvePortlessStateDirs({}, "/home/u")).toEqual([
      "/home/u/.portless",
      "/tmp/portless",
    ]);
  });

  test("readPortlessSnapshot loads routes, proxy.port, and proxy.tls defensively", () => {
    const dir = makeTempDir();
    const missing = join(makeTempDir(), "does-not-exist");
    const corrupt = makeTempDir();

    writeFileSync(
      join(dir, "routes.json"),
      JSON.stringify([
        { hostname: "web.localhost", port: 4127, registeredAt: 10 },
        { hostname: "api.localhost", port: 4128, registeredAt: 20 },
      ]),
    );
    writeFileSync(join(dir, "proxy.port"), "443\n");
    writeFileSync(join(dir, "proxy.tls"), "1\n");
    writeFileSync(join(corrupt, "routes.json"), "{not-json");
    writeFileSync(join(corrupt, "proxy.port"), "invalid");

    const snapshot = readPortlessSnapshot({ dirs: [missing, corrupt, dir] });
    expect(snapshot.tls).toBe(true);
    expect([...snapshot.proxyPorts]).toEqual([443]);
    expect(snapshot.routesByPort.get(4127)?.displayName).toBe("web");
    expect(snapshot.routesByHostname.get("api.localhost")?.port).toBe(4128);
  });

  test("createPortlessReader caches within ttlMs and refreshes afterwards", () => {
    const dir = makeTempDir();
    writeFileSync(
      join(dir, "routes.json"),
      JSON.stringify([{ hostname: "a.localhost", port: 4001 }]),
    );

    let clock = 1000;
    const read = createPortlessReader({
      dirs: [dir],
      ttlMs: 500,
      now: () => clock,
    });
    expect(read().routesByPort.get(4001)?.displayName).toBe("a");

    writeFileSync(
      join(dir, "routes.json"),
      JSON.stringify([{ hostname: "b.localhost", port: 4002 }]),
    );
    clock = 1200;
    expect(read().routesByPort.get(4001)?.displayName).toBe("a");

    clock = 1600;
    expect(read().routesByPort.has(4001)).toBe(false);
    expect(read().routesByPort.get(4002)?.displayName).toBe("b");
  });
});
