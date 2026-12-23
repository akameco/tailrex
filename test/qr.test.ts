import { describe, expect, test } from "bun:test";
import { encodeQr, renderQrTerminal, type QrMatrix } from "../scripts/qr";

const VERSION_SPECS = [
  {
    version: 1,
    totalCodewords: 26,
    ecPerBlock: 7,
    numBlocks: 1,
    alignCenters: [] as const,
  },
  {
    version: 2,
    totalCodewords: 44,
    ecPerBlock: 10,
    numBlocks: 1,
    alignCenters: [6, 18] as const,
  },
  {
    version: 3,
    totalCodewords: 70,
    ecPerBlock: 15,
    numBlocks: 1,
    alignCenters: [6, 22] as const,
  },
  {
    version: 4,
    totalCodewords: 100,
    ecPerBlock: 20,
    numBlocks: 1,
    alignCenters: [6, 26] as const,
  },
  {
    version: 5,
    totalCodewords: 134,
    ecPerBlock: 26,
    numBlocks: 1,
    alignCenters: [6, 30] as const,
  },
  {
    version: 6,
    totalCodewords: 172,
    ecPerBlock: 18,
    numBlocks: 2,
    alignCenters: [6, 34] as const,
  },
  {
    version: 7,
    totalCodewords: 196,
    ecPerBlock: 20,
    numBlocks: 2,
    alignCenters: [6, 22, 38] as const,
  },
  {
    version: 8,
    totalCodewords: 242,
    ecPerBlock: 24,
    numBlocks: 2,
    alignCenters: [6, 24, 42] as const,
  },
  {
    version: 9,
    totalCodewords: 292,
    ecPerBlock: 30,
    numBlocks: 2,
    alignCenters: [6, 26, 46] as const,
  },
  {
    version: 10,
    totalCodewords: 346,
    ecPerBlock: 18,
    numBlocks: 4,
    alignCenters: [6, 28, 50] as const,
  },
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!;
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsSyndromes(block: Uint8Array, ecLen: number): number[] {
  const syndromes: number[] = [];
  for (let i = 0; i < ecLen; i++) {
    const root = GF_EXP[i]!;
    let acc = 0;
    for (let j = 0; j < block.length; j++) {
      acc = gfMul(acc, root) ^ block[j]!;
    }
    syndromes.push(acc);
  }
  return syndromes;
}

function bchRemainder(value: number, degree: number, poly: number): number {
  let rem = value;
  for (let i = 0; i < degree; i++) {
    rem = (rem << 1) ^ ((rem >>> (degree - 1)) * poly);
  }
  return rem;
}

function buildFunctionMask(version: number, size: number): Uint8Array {
  const spec = VERSION_SPECS[version - 1]!;
  const isFunc = new Uint8Array(size * size);
  const mark = (r: number, c: number) => {
    if (r >= 0 && r < size && c >= 0 && c < size) isFunc[r * size + c] = 1;
  };
  const markFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) mark(top + dr, left + dc);
    }
  };
  markFinder(0, 0);
  markFinder(0, size - 7);
  markFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    mark(6, i);
    mark(i, 6);
  }

  for (const r of spec.alignCenters) {
    for (const c of spec.alignCenters) {
      if (
        (r <= 8 && c <= 8) ||
        (r <= 8 && c >= size - 9) ||
        (r >= size - 9 && c <= 8)
      ) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) mark(r + dr, c + dc);
      }
    }
  }

  for (let k = 0; k <= 8; k++) {
    mark(k, 8);
    mark(8, k);
  }
  for (let k = 0; k < 8; k++) mark(8, size - 1 - k);
  for (let k = 0; k < 7; k++) mark(size - 7 + k, 8);
  mark(4 * version + 9, 8);

  if (version >= 7) {
    for (let i = 0; i < 18; i++) {
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      mark(b, a);
      mark(a, b);
    }
  }
  return isFunc;
}

function readFormatCopies(matrix: QrMatrix): [number, number] {
  const { size, modules } = matrix;
  const at = (r: number, c: number) => modules[r * size + c]!;
  let copy1 = 0;
  for (let k = 0; k <= 5; k++) copy1 |= at(k, 8) << k;
  copy1 |= at(7, 8) << 6;
  copy1 |= at(8, 8) << 7;
  copy1 |= at(8, 7) << 8;
  for (let k = 9; k < 15; k++) copy1 |= at(8, 14 - k) << k;

  let copy2 = 0;
  for (let k = 0; k < 8; k++) copy2 |= at(8, size - 1 - k) << k;
  for (let k = 8; k < 15; k++) copy2 |= at(size - 15 + k, 8) << k;
  return [copy1, copy2];
}

function readVersionCopies(matrix: QrMatrix): [number, number] {
  const { size, modules } = matrix;
  const at = (r: number, c: number) => modules[r * size + c]!;
  let bottomLeft = 0;
  let topRight = 0;
  for (let i = 0; i < 18; i++) {
    const a = Math.floor(i / 3);
    const b = size - 11 + (i % 3);
    bottomLeft |= at(b, a) << i;
    topRight |= at(a, b) << i;
  }
  return [bottomLeft, topRight];
}

function isMasked(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0:
      return (row + col) % 2 === 0;
    case 1:
      return row % 2 === 0;
    case 2:
      return col % 3 === 0;
    case 3:
      return (row + col) % 3 === 0;
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    case 7:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    default:
      throw new Error(`unexpected mask: ${mask}`);
  }
}

function decodeQr(matrix: QrMatrix): string {
  const { version, size, modules } = matrix;
  const spec = VERSION_SPECS[version - 1]!;
  const [format1, format2] = readFormatCopies(matrix);
  expect(format1).toBe(format2);

  const unmaskedFormat = format1 ^ 0x5412;
  const formatData = unmaskedFormat >>> 10;
  expect(bchRemainder(formatData, 10, 0x537)).toBe(unmaskedFormat & 0x3ff);
  const eccLevel = formatData >>> 3;
  const mask = formatData & 0x7;
  expect(eccLevel).toBe(0b01);

  const isFunc = buildFunctionMask(version, size);
  const bits: number[] = [];
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step;
      for (let colOffset = 0; colOffset < 2; colOffset++) {
        const col = right - colOffset;
        const idx = row * size + col;
        if (isFunc[idx]) continue;
        const raw = modules[idx]!;
        bits.push(isMasked(mask, row, col) ? raw ^ 1 : raw);
      }
    }
    upward = !upward;
  }

  const codewords = new Uint8Array(spec.totalCodewords);
  for (let i = 0; i < spec.totalCodewords; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) {
      byte = (byte << 1) | bits[i * 8 + b]!;
    }
    codewords[i] = byte;
  }

  const { totalCodewords, ecPerBlock, numBlocks } = spec;
  const numShortBlocks = numBlocks - (totalCodewords % numBlocks);
  const shortBlockLen = Math.floor(totalCodewords / numBlocks);
  const dataLengths = Array.from(
    { length: numBlocks },
    (_, i) => shortBlockLen - ecPerBlock + (i < numShortBlocks ? 0 : 1),
  );
  const dataBlocks = dataLengths.map((len) => new Uint8Array(len));
  const ecBlocks = Array.from(
    { length: numBlocks },
    () => new Uint8Array(ecPerBlock),
  );

  let pos = 0;
  const maxDataLen = Math.max(...dataLengths);
  for (let col = 0; col < maxDataLen; col++) {
    for (let i = 0; i < numBlocks; i++) {
      if (col < dataBlocks[i]!.length) dataBlocks[i]![col] = codewords[pos++]!;
    }
  }
  for (let col = 0; col < ecPerBlock; col++) {
    for (let i = 0; i < numBlocks; i++) {
      ecBlocks[i]![col] = codewords[pos++]!;
    }
  }
  expect(pos).toBe(totalCodewords);

  for (let i = 0; i < numBlocks; i++) {
    const full = new Uint8Array(dataBlocks[i]!.length + ecPerBlock);
    full.set(dataBlocks[i]!, 0);
    full.set(ecBlocks[i]!, dataBlocks[i]!.length);
    expect(rsSyndromes(full, ecPerBlock)).toEqual(
      new Array(ecPerBlock).fill(0),
    );
  }

  const dataBytes = new Uint8Array(dataLengths.reduce((a, b) => a + b, 0));
  let offset = 0;
  for (const block of dataBlocks) {
    dataBytes.set(block, offset);
    offset += block.length;
  }

  let bitPos = 0;
  const readBits = (count: number) => {
    let val = 0;
    for (let i = 0; i < count; i++) {
      val =
        (val << 1) | ((dataBytes[bitPos >>> 3]! >>> (7 - (bitPos & 7))) & 1);
      bitPos++;
    }
    return val;
  };

  expect(readBits(4)).toBe(0b0100);
  const lenBits = version <= 9 ? 8 : 16;
  const byteLen = readBits(lenBits);
  const out = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i++) out[i] = readBits(8);
  return new TextDecoder().decode(out);
}

function unrenderMatrix(
  rendered: string,
  options: { indent: string; quietZone: number; color: boolean },
): boolean[][] {
  const { indent, quietZone, color } = options;
  const rows: boolean[][] = [];
  for (const line of rendered.split("\n")) {
    expect(line.startsWith(indent)).toBe(true);
    let body = line.slice(indent.length);
    if (color) {
      expect(body.startsWith("\x1b[38;5;16;48;5;231m")).toBe(true);
      expect(body.endsWith("\x1b[0m")).toBe(true);
      body = body.slice("\x1b[38;5;16;48;5;231m".length, -"\x1b[0m".length);
    } else {
      expect(body.includes("\x1b")).toBe(false);
    }
    const top: boolean[] = [];
    const bottom: boolean[] = [];
    for (const ch of body) {
      let t: boolean;
      let b: boolean;
      if (color) {
        if (ch === "█") [t, b] = [true, true];
        else if (ch === "▀") [t, b] = [true, false];
        else if (ch === "▄") [t, b] = [false, true];
        else if (ch === " ") [t, b] = [false, false];
        else throw new Error(`unexpected glyph: ${ch}`);
      } else {
        if (ch === "█") [t, b] = [false, false];
        else if (ch === "▀") [t, b] = [false, true];
        else if (ch === "▄") [t, b] = [true, false];
        else if (ch === " ") [t, b] = [true, true];
        else throw new Error(`unexpected glyph: ${ch}`);
      }
      top.push(t);
      bottom.push(b);
    }
    rows.push(top, bottom);
  }
  const totalWidth = rows[0]!.length;
  const size = totalWidth - quietZone * 2;
  for (let r = 0; r < size; r++) {
    expect(rows[r + quietZone]!.length).toBe(totalWidth);
  }
  return rows
    .slice(quietZone, quietZone + size)
    .map((row) => row.slice(quietZone, quietZone + size));
}

describe("scripts/qr", () => {
  test("selects the smallest version for boundary byte lengths 1..10", () => {
    const boundaries = [
      [17, 1],
      [18, 2],
      [32, 2],
      [53, 3],
      [78, 4],
      [106, 5],
      [134, 6],
      [154, 7],
      [192, 8],
      [230, 9],
      [271, 10],
    ] as const;

    for (const [len, expectedVersion] of boundaries) {
      const qr = encodeQr("a".repeat(len));
      expect(qr.version).toBe(expectedVersion);
      expect(qr.size).toBe(expectedVersion * 4 + 17);
      expect(qr.modules.length).toBe(qr.size * qr.size);
    }
  });

  test("throws RangeError when payload exceeds 271 UTF-8 bytes", () => {
    expect(() => encodeQr("a".repeat(272))).toThrow(RangeError);
    expect(() => encodeQr("あ".repeat(91))).toThrow(RangeError);
  });

  test("places finder, separator, timing, dark module, alignment, format, and version patterns", () => {
    for (const version of [1, 2, 6, 7, 10]) {
      const lengths = { 1: 10, 2: 24, 6: 120, 7: 145, 10: 250 } as const;
      const qr = encodeQr("x".repeat(lengths[version as keyof typeof lengths]));
      expect(qr.version).toBe(version);
      const { size, modules } = qr;
      const at = (r: number, c: number) => modules[r * size + c]!;

      for (const [top, left] of [
        [0, 0],
        [0, size - 7],
        [size - 7, 0],
      ] as const) {
        for (let dr = -1; dr <= 7; dr++) {
          for (let dc = -1; dc <= 7; dc++) {
            const r = top + dr;
            const c = left + dc;
            if (r < 0 || r >= size || c < 0 || c >= size) continue;
            const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
            const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
            expect(at(r, c)).toBe(inOuter && dist !== 2 ? 1 : 0);
          }
        }
      }

      for (let i = 8; i < size - 8; i++) {
        expect(at(6, i)).toBe((i & 1) === 0 ? 1 : 0);
        expect(at(i, 6)).toBe((i & 1) === 0 ? 1 : 0);
      }

      expect(at(4 * version + 9, 8)).toBe(1);

      const centers = VERSION_SPECS[version - 1]!.alignCenters;
      for (const r of centers) {
        for (const c of centers) {
          if (
            (r <= 8 && c <= 8) ||
            (r <= 8 && c >= size - 9) ||
            (r >= size - 9 && c <= 8)
          ) {
            continue;
          }
          for (let dr = -2; dr <= 2; dr++) {
            for (let dc = -2; dc <= 2; dc++) {
              const dist = Math.max(Math.abs(dr), Math.abs(dc));
              expect(at(r + dr, c + dc)).toBe(dist !== 1 ? 1 : 0);
            }
          }
        }
      }

      const [f1, f2] = readFormatCopies(qr);
      expect(f1).toBe(f2);

      if (version >= 7) {
        const expectedVersionBits =
          (version << 12) | bchRemainder(version, 12, 0x1f25);
        const [v1, v2] = readVersionCopies(qr);
        expect(v1).toBe(expectedVersionBits);
        expect(v2).toBe(expectedVersionBits);
      }
    }
  });

  test("round-trips payloads across versions 1..10 including UTF-8 and empty string", () => {
    const cases: Array<[string, number]> = [
      ["", 1],
      ["https://a.ts.net/", 1],
      ["https://macbook-pro.tail12345.ts.net:7443/", 3],
      [`https://${"host".repeat(13)}.ts.net:7443/`, 4],
      [`https://${"host".repeat(18)}.ts.net:7443/`, 5],
      [`https://${"host".repeat(25)}.ts.net:7443/`, 6],
      [`https://${"host".repeat(31)}.ts.net:7443/`, 7],
      [`https://${"host".repeat(39)}.ts.net:7443/`, 8],
      [`https://${"host".repeat(48)}.ts.net:7443/`, 9],
      [`https://${"host".repeat(58)}.ts.net:7443/`, 10],
      ["https://tailrex.example/日本語", 3],
    ];

    for (const [text, expectedVersion] of cases) {
      const qr = encodeQr(text);
      expect(qr.version).toBe(expectedVersion);
      expect(decodeQr(qr)).toBe(text);
    }
  });

  test("renderQrTerminal preserves matrix geometry in color and plain modes", () => {
    const url = "https://macbook-pro.tail12345.ts.net:7443/";
    const qr = encodeQr(url);
    const quietZone = 2;
    const indent = "  ";
    const expectedLineCount = Math.ceil((qr.size + quietZone * 2) / 2);

    for (const color of [true, false]) {
      const rendered = renderQrTerminal(url, { indent, quietZone, color });
      const lines = rendered.split("\n");
      expect(lines.length).toBe(expectedLineCount);

      const stripAnsi = (s: string) =>
        s.replace(
          new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*m`, "g"),
          "",
        );
      const width = stripAnsi(lines[0]!).length;
      expect(width).toBe(indent.length + qr.size + quietZone * 2);
      for (const line of lines) expect(stripAnsi(line).length).toBe(width);

      const reconstructed = unrenderMatrix(rendered, {
        indent,
        quietZone,
        color,
      });
      for (let r = 0; r < qr.size; r++) {
        for (let c = 0; c < qr.size; c++) {
          expect(reconstructed[r]![c]).toBe(qr.modules[r * qr.size + c] === 1);
        }
      }
    }
  });
});
