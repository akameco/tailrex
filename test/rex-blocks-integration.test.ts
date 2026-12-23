import "./isolated-rex";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rexSocketPath, rexSocketUrl } from "../server/rexsocket";
import {
  FS_BROWSER_FLAVOR,
  FILE_VIEWER_FLAVOR,
  hasExtendedBlocks,
  supportsOpenItems,
} from "../web/src/core/rex-capabilities";
import {
  createTarArchive,
  extractFirstRegularFileFromTar,
} from "../web/src/core/tar";
import {
  RexControl,
  type BlocksCreated,
  type DataTicket,
  type SessionCreated,
} from "../web/src/rex";
import { downloadBytes, uploadBytes } from "../web/src/rex-bytes";
import { Store } from "../web/src/store";
import { TermStream } from "../web/src/termstream";
import { frameToText, loadVtModule, VtTerminal } from "../web/src/vt";

const sock = rexSocketPath();
const wasmPath = join(import.meta.dir, "../vt/zig-out/bin/rexvt.wasm");
const wasmEnabled = existsSync(wasmPath);
const enabled = existsSync(sock);
const tempDir = enabled
  ? mkdtempSync(join(tmpdir(), "tailrex-blocks-integration-"))
  : "";
const url = enabled ? rexSocketUrl(sock, tempDir) : (p: string) => p;

let rex: RexControl;
let store: Store;
let sessionId = "";
let shellBlockId = "";
let supportsRex11 = false;

beforeAll(async () => {
  if (!enabled) return;
  rex = new RexControl(url("/api/control"), {
    name: "tailrex-blocks-test",
    version: "0",
    platform: "other",
  });
  await rex.connect();
  store = new Store(rex);
  const created = await rex.call<SessionCreated>("session.create", {
    label: "tailrex-blocks-test",
    initial_windows: [
      {
        layout: {
          block: {
            flavor: "com.superlogical.terminal.shell",
            options: { command: ["/bin/sh"], cwd: tempDir },
          },
        },
      },
    ],
  });
  sessionId = created.session_id;
  await rex.call("session.attach", { session_id: sessionId });
  await store.load();
  const session = store.session(sessionId);
  shellBlockId = session?.view?.windows[0]?.focused_block_id ?? "";
  supportsRex11 =
    rex.negotiatedApiRevision > 31 && hasExtendedBlocks(store.catalog);
});

afterAll(async () => {
  if (!enabled) return;
  if (sessionId) {
    await rex
      .call("session.destroy", { session_id: sessionId })
      .catch(() => {});
  }
  store?.dispose();
  rex?.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("Rex 1.1 blocks integration", () => {
  test.skipIf(!enabled)(
    "negotiates api revision and populates catalog without failing on 1.0 or 1.1",
    () => {
      expect(rex.negotiatedApiRevision).toBeGreaterThanOrEqual(31);
      expect(store.catalog.creators.size).toBeGreaterThan(0);
      expect(store.serverVersion?.rex_version).toBeTruthy();
      if (supportsRex11) {
        expect(rex.negotiatedApiRevision).toBeGreaterThanOrEqual(64);
        expect(store.catalog.flavors.has(FS_BROWSER_FLAVOR)).toBe(true);
        expect(store.catalog.flavors.has(FILE_VIEWER_FLAVOR)).toBe(true);
        expect(
          supportsOpenItems(rex.negotiatedApiRevision, store.catalog),
        ).toBe(true);
      } else {
        expect(hasExtendedBlocks(store.catalog)).toBe(false);
      }
    },
  );

  test.skipIf(!enabled)(
    "creates fs.browser, queries selected, downloads and uploads via tar bytes stream, opens viewer, and calls terminal.input",
    async () => {
      if (!supportsRex11) return;

      const samplePath = join(tempDir, "alpha.txt");
      writeFileSync(samplePath, "hello-fs-block\n");

      const split = await rex.call<BlocksCreated>("session.new_split", {
        session_id: sessionId,
        anchor_id: shellBlockId,
        direction: "horizontal",
        side: "after",
        layout: {
          block: {
            flavor: FS_BROWSER_FLAVOR,
            options: { working_dir: tempDir },
          },
        },
        focus: true,
      });
      const fsBlockId = split.block_ids?.[0] ?? split.block_id;
      await store.refreshSession(sessionId);

      const selBefore = await rex.call("block.method", {
        session_id: sessionId,
        block_id: fsBlockId,
        method: "selected",
        args: {},
      });
      let selectedPath =
        (selBefore as { items?: { path: string }[] }).items?.[0]?.path ?? "";
      if (!selectedPath) {
        await rex.call("client.key", {
          session_id: sessionId,
          block_id: fsBlockId,
          key: {
            key: "arrow_down",
            mods: "",
            consumed_mods: "",
            text: "",
            unshifted_codepoint: 0,
            composing: false,
            action: "press",
          },
        });
        await Bun.sleep(200);
        const selAfter = (await rex.call("block.method", {
          session_id: sessionId,
          block_id: fsBlockId,
          method: "selected",
          args: {},
        })) as { items?: { path: string }[] };
        selectedPath = selAfter.items?.[0]?.path ?? "";
      }
      expect(selectedPath.endsWith("/alpha.txt")).toBe(true);

      // Download single file via fs.download_begin + tar extract
      const dlMeta = (await rex.call("block.method", {
        session_id: sessionId,
        block_id: fsBlockId,
        method: "download_begin",
        args: {
          ref: `download:${crypto.randomUUID()}`,
          paths: [samplePath],
          recursive: false,
        },
      })) as { ticket: string };
      const tarBytes = await downloadBytes(url("/api/data"), dlMeta.ticket);
      const extracted = extractFirstRegularFileFromTar(tarBytes);
      expect(extracted).not.toBeNull();
      expect(new TextDecoder().decode(extracted!.bytes)).toBe(
        "hello-fs-block\n",
      );

      // Upload single file via fs.upload_begin + tar archive + uploadBytes
      const uploadedName = "uploaded-from-test.txt";
      const uploadedContent = new TextEncoder().encode("upload-ok\n");
      const uploadTar = createTarArchive([
        { name: uploadedName, bytes: uploadedContent },
      ]);
      const upMeta = (await rex.call("block.method", {
        session_id: sessionId,
        block_id: fsBlockId,
        method: "upload_begin",
        args: {
          ref: `upload:${crypto.randomUUID()}`,
          path: tempDir,
          roots: 1,
          entries: 1,
          size: uploadedContent.byteLength,
        },
      })) as { ticket: string };
      await uploadBytes(url("/api/data"), upMeta.ticket, uploadTar);
      expect(readFileSync(join(tempDir, uploadedName), "utf8")).toBe(
        "upload-ok\n",
      );

      // session.open_items opens sample file in a new viewer block
      const opened = (await rex.call("session.open_items", {
        session_id: sessionId,
        opener: fsBlockId,
        items: [{ kind: "file", path: samplePath, name: "alpha.txt" }],
      })) as { block_id?: string; block_ids?: string[] };
      const viewerId = opened.block_id ?? opened.block_ids?.[0];
      expect(viewerId).toBeTruthy();

      if (wasmEnabled && viewerId) {
        const mod = await loadVtModule(
          async () => (await Bun.file(wasmPath).arrayBuffer()) as ArrayBuffer,
        );
        const readBlockScreen = async (
          targetBlockId: string,
          expectedText: string,
        ) => {
          const vt = await VtTerminal.create(mod);
          const { ticket } = await rex.call<DataTicket>("data.connect", {
            session_id: sessionId,
            block_id: targetBlockId,
            data_ref_id: "terminal",
            subprotocol: "rex.data.terminal.v1",
          });
          let ready = false;
          const ts = new TermStream(url("/api/data"), vt, {
            onReady: () => {
              ready = true;
            },
            onChange: () => {},
            onMessage: () => {},
            onEnd: () => {},
          });
          try {
            ts.open(ticket);
            for (let i = 0; i < 50 && !ready; i++) await Bun.sleep(100);
            expect(ready).toBe(true);
            let text = "";
            for (let i = 0; i < 30; i++) {
              const frame = vt.render();
              text = frame ? frameToText(frame) : "";
              if (text.includes(expectedText)) break;
              await Bun.sleep(100);
            }
            expect(text).toContain(expectedText);
          } finally {
            ts.close();
            vt.dispose();
          }
        };

        await readBlockScreen(fsBlockId, "alpha.txt");
        await readBlockScreen(viewerId, "hello-fs-block");
      }

      // Atomic terminal.input
      await rex.call("block.method", {
        session_id: sessionId,
        block_id: shellBlockId,
        method: "input",
        args: { parts: [{ paste: "echo ok" }, { key: "enter" }] },
      });
    },
  );
});
