import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { VtTerminal, loadVtModule } from "../web/src/vt";

const wasmPath = join(import.meta.dir, "../vt/zig-out/bin/rexvt.wasm");
const enc = new TextEncoder();
const osc52 = (target: string, text: string) =>
  `\x1b]52;${target};${Buffer.from(text).toString("base64")}\x07`;

async function vt() {
  const mod = await loadVtModule(
    async () => (await Bun.file(wasmPath).arrayBuffer()) as ArrayBuffer,
  );
  const terminal = await VtTerminal.create(mod);
  terminal.initBlank(40, 4);
  return terminal;
}

test.skipIf(!existsSync(wasmPath))(
  "an OSC 52 write hands its text over once",
  async () => {
    const terminal = await vt();
    expect(terminal.takeClipboard()).toBeNull();
    terminal.write(enc.encode(`before${osc52("c", "コピー ok\n2行目")}after`));
    expect(terminal.takeClipboard()).toBe("コピー ok\n2行目");
    expect(terminal.takeClipboard()).toBeNull();
  },
);

test.skipIf(!existsSync(wasmPath))(
  "the latest of several writes wins",
  async () => {
    const terminal = await vt();
    terminal.write(enc.encode(osc52("c", "first") + osc52("c", "second")));
    expect(terminal.takeClipboard()).toBe("second");
  },
);

test.skipIf(!existsSync(wasmPath))(
  "writes to the primary selection are ignored",
  async () => {
    const terminal = await vt();
    terminal.write(enc.encode(osc52("p", "primary")));
    expect(terminal.takeClipboard()).toBeNull();
  },
);

test.skipIf(!existsSync(wasmPath))(
  "an OSC 52 write split across chunks still arrives",
  async () => {
    const terminal = await vt();
    const sequence = enc.encode(osc52("c", "split"));
    terminal.write(sequence.subarray(0, 7));
    expect(terminal.takeClipboard()).toBeNull();
    terminal.write(sequence.subarray(7));
    expect(terminal.takeClipboard()).toBe("split");
  },
);
