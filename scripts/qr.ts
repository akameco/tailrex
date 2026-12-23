export type QrMatrix = {
  version: number;
  size: number;
  modules: Uint8Array;
};

type VersionSpec = {
  version: number;
  totalCodewords: number;
  ecPerBlock: number;
  numBlocks: number;
  alignCenters: readonly number[];
};

const ECC_LEVEL_L_BITS = 0b01;
const BYTE_MODE_BITS = 0b0100;
const FORMAT_INFO_MASK = 0x5412;
const FORMAT_INFO_POLY = 0x537;
const VERSION_INFO_POLY = 0x1f25;
const GF_POLY = 0x11d;
const PAD_BYTES = [0xec, 0x11] as const;

const VERSION_SPECS: readonly VersionSpec[] = [
  {
    version: 1,
    totalCodewords: 26,
    ecPerBlock: 7,
    numBlocks: 1,
    alignCenters: [],
  },
  {
    version: 2,
    totalCodewords: 44,
    ecPerBlock: 10,
    numBlocks: 1,
    alignCenters: [6, 18],
  },
  {
    version: 3,
    totalCodewords: 70,
    ecPerBlock: 15,
    numBlocks: 1,
    alignCenters: [6, 22],
  },
  {
    version: 4,
    totalCodewords: 100,
    ecPerBlock: 20,
    numBlocks: 1,
    alignCenters: [6, 26],
  },
  {
    version: 5,
    totalCodewords: 134,
    ecPerBlock: 26,
    numBlocks: 1,
    alignCenters: [6, 30],
  },
  {
    version: 6,
    totalCodewords: 172,
    ecPerBlock: 18,
    numBlocks: 2,
    alignCenters: [6, 34],
  },
  {
    version: 7,
    totalCodewords: 196,
    ecPerBlock: 20,
    numBlocks: 2,
    alignCenters: [6, 22, 38],
  },
  {
    version: 8,
    totalCodewords: 242,
    ecPerBlock: 24,
    numBlocks: 2,
    alignCenters: [6, 24, 42],
  },
  {
    version: 9,
    totalCodewords: 292,
    ecPerBlock: 30,
    numBlocks: 2,
    alignCenters: [6, 26, 46],
  },
  {
    version: 10,
    totalCodewords: 346,
    ecPerBlock: 18,
    numBlocks: 4,
    alignCenters: [6, 28, 50],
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
    if (x & 0x100) x ^= GF_POLY;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function buildGeneratorPolynomial(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      const coeff = poly[j]!;
      next[j] = next[j]! ^ coeff;
      next[j + 1] = next[j + 1]! ^ gfMul(coeff, root);
    }
    poly = next;
  }
  return poly;
}

function computeReedSolomonEc(data: Uint8Array, ecLen: number): Uint8Array {
  const generator = buildGeneratorPolynomial(ecLen);
  const remainder = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i]! ^ remainder[0]!;
    remainder.copyWithin(0, 1);
    remainder[ecLen - 1] = 0;
    for (let j = 0; j < ecLen; j++) {
      remainder[j] = remainder[j]! ^ gfMul(generator[j + 1]!, factor);
    }
  }
  return remainder;
}

function byteCountBits(version: number): number {
  return version <= 9 ? 8 : 16;
}

function dataCodewordCount(spec: VersionSpec): number {
  return spec.totalCodewords - spec.ecPerBlock * spec.numBlocks;
}

function selectVersion(byteLength: number): VersionSpec {
  for (const spec of VERSION_SPECS) {
    const requiredBits = 4 + byteCountBits(spec.version) + byteLength * 8;
    if (requiredBits <= dataCodewordCount(spec) * 8) {
      return spec;
    }
  }
  throw new RangeError(
    `QR payload is too long (${byteLength} bytes); maximum supported is 271 bytes.`,
  );
}

class BitBuffer {
  readonly bytes: number[] = [];
  bitLength = 0;

  push(value: number, length: number): void {
    for (let i = length - 1; i >= 0; i--) {
      const bit = (value >>> i) & 1;
      const byteIndex = this.bitLength >>> 3;
      if (byteIndex === this.bytes.length) this.bytes.push(0);
      if (bit)
        this.bytes[byteIndex] =
          this.bytes[byteIndex]! | (1 << (7 - (this.bitLength & 7)));
      this.bitLength++;
    }
  }
}

function buildDataCodewords(
  payload: Uint8Array,
  spec: VersionSpec,
): Uint8Array {
  const capacityCodewords = dataCodewordCount(spec);
  const capacityBits = capacityCodewords * 8;
  const bits = new BitBuffer();

  bits.push(BYTE_MODE_BITS, 4);
  bits.push(payload.length, byteCountBits(spec.version));
  for (const byte of payload) bits.push(byte, 8);

  const terminatorBits = Math.min(4, capacityBits - bits.bitLength);
  bits.push(0, terminatorBits);

  const alignBits = (8 - (bits.bitLength & 7)) & 7;
  bits.push(0, alignBits);

  const result = new Uint8Array(capacityCodewords);
  for (let i = 0; i < bits.bytes.length; i++) result[i] = bits.bytes[i]!;
  for (let i = bits.bytes.length; i < capacityCodewords; i++) {
    result[i] = PAD_BYTES[(i - bits.bytes.length) & 1]!;
  }
  return result;
}

function interleaveCodewords(data: Uint8Array, spec: VersionSpec): Uint8Array {
  const { totalCodewords, ecPerBlock, numBlocks } = spec;
  const numShortBlocks = numBlocks - (totalCodewords % numBlocks);
  const shortBlockLen = Math.floor(totalCodewords / numBlocks);
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];

  let offset = 0;
  for (let i = 0; i < numBlocks; i++) {
    const blockDataLen =
      shortBlockLen - ecPerBlock + (i < numShortBlocks ? 0 : 1);
    const blockData = data.subarray(offset, offset + blockDataLen);
    offset += blockDataLen;
    dataBlocks.push(blockData);
    ecBlocks.push(computeReedSolomonEc(blockData, ecPerBlock));
  }

  const interleaved = new Uint8Array(totalCodewords);
  let pos = 0;
  const maxDataLen =
    shortBlockLen - ecPerBlock + (numShortBlocks < numBlocks ? 1 : 0);
  for (let col = 0; col < maxDataLen; col++) {
    for (const block of dataBlocks) {
      if (col < block.length) interleaved[pos++] = block[col]!;
    }
  }
  for (let col = 0; col < ecPerBlock; col++) {
    for (const block of ecBlocks) {
      interleaved[pos++] = block[col]!;
    }
  }
  return interleaved;
}

function computeBch(value: number, degree: number, generator: number): number {
  let rem = value;
  for (let i = 0; i < degree; i++) {
    rem = (rem << 1) ^ ((rem >>> (degree - 1)) * generator);
  }
  return rem;
}

function formatInfoBits(mask: number): number {
  const data = (ECC_LEVEL_L_BITS << 3) | mask;
  const bch = computeBch(data, 10, FORMAT_INFO_POLY);
  return ((data << 10) | bch) ^ FORMAT_INFO_MASK;
}

function versionInfoBits(version: number): number {
  const bch = computeBch(version, 12, VERSION_INFO_POLY);
  return (version << 12) | bch;
}

function setFunctionModule(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  row: number,
  col: number,
  dark: boolean,
): void {
  const idx = row * size + col;
  modules[idx] = dark ? 1 : 0;
  isFunction[idx] = 1;
}

function placeFinderPattern(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  top: number,
  left: number,
): void {
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = top + dr;
      const c = left + dc;
      if (r < 0 || r >= size || c < 0 || c >= size) continue;
      const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
      const dark = inOuter && dist !== 2;
      setFunctionModule(modules, isFunction, size, r, c, dark);
    }
  }
}

function placeAlignmentPattern(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  centerRow: number,
  centerCol: number,
): void {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      setFunctionModule(
        modules,
        isFunction,
        size,
        centerRow + dr,
        centerCol + dc,
        dist !== 1,
      );
    }
  }
}

function overlapsFinder(row: number, col: number, size: number): boolean {
  return (
    (row <= 8 && col <= 8) ||
    (row <= 8 && col >= size - 9) ||
    (row >= size - 9 && col <= 8)
  );
}

function writeFormatInfo(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  mask: number,
): void {
  const bits = formatInfoBits(mask);
  for (let k = 0; k <= 5; k++) {
    setFunctionModule(
      modules,
      isFunction,
      size,
      k,
      8,
      ((bits >>> k) & 1) === 1,
    );
  }
  setFunctionModule(modules, isFunction, size, 7, 8, ((bits >>> 6) & 1) === 1);
  setFunctionModule(modules, isFunction, size, 8, 8, ((bits >>> 7) & 1) === 1);
  setFunctionModule(modules, isFunction, size, 8, 7, ((bits >>> 8) & 1) === 1);
  for (let k = 9; k < 15; k++) {
    setFunctionModule(
      modules,
      isFunction,
      size,
      8,
      14 - k,
      ((bits >>> k) & 1) === 1,
    );
  }
  for (let k = 0; k < 8; k++) {
    setFunctionModule(
      modules,
      isFunction,
      size,
      8,
      size - 1 - k,
      ((bits >>> k) & 1) === 1,
    );
  }
  for (let k = 8; k < 15; k++) {
    setFunctionModule(
      modules,
      isFunction,
      size,
      size - 15 + k,
      8,
      ((bits >>> k) & 1) === 1,
    );
  }
}

function writeVersionInfo(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  version: number,
): void {
  if (version < 7) return;
  const bits = versionInfoBits(version);
  for (let i = 0; i < 18; i++) {
    const dark = ((bits >>> i) & 1) === 1;
    const a = Math.floor(i / 3);
    const b = size - 11 + (i % 3);
    setFunctionModule(modules, isFunction, size, b, a, dark);
    setFunctionModule(modules, isFunction, size, a, b, dark);
  }
}

function placeFunctionPatterns(
  modules: Uint8Array,
  isFunction: Uint8Array,
  spec: VersionSpec,
  size: number,
): void {
  placeFinderPattern(modules, isFunction, size, 0, 0);
  placeFinderPattern(modules, isFunction, size, 0, size - 7);
  placeFinderPattern(modules, isFunction, size, size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    const dark = (i & 1) === 0;
    setFunctionModule(modules, isFunction, size, 6, i, dark);
    setFunctionModule(modules, isFunction, size, i, 6, dark);
  }

  for (const r of spec.alignCenters) {
    for (const c of spec.alignCenters) {
      if (!overlapsFinder(r, c, size)) {
        placeAlignmentPattern(modules, isFunction, size, r, c);
      }
    }
  }

  writeFormatInfo(modules, isFunction, size, 0);
  writeVersionInfo(modules, isFunction, size, spec.version);
  setFunctionModule(modules, isFunction, size, 4 * spec.version + 9, 8, true);
}

function placeCodewords(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  codewords: Uint8Array,
): void {
  const totalBits = codewords.length * 8;
  let bitIndex = 0;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step;
      for (let colOffset = 0; colOffset < 2; colOffset++) {
        const col = right - colOffset;
        const idx = row * size + col;
        if (isFunction[idx]) continue;
        let dark = false;
        if (bitIndex < totalBits) {
          const byte = codewords[bitIndex >>> 3]!;
          dark = ((byte >>> (7 - (bitIndex & 7))) & 1) === 1;
          bitIndex++;
        }
        modules[idx] = dark ? 1 : 0;
      }
    }
    upward = !upward;
  }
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
      throw new RangeError(`Invalid QR mask: ${mask}`);
  }
}

function applyMask(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  mask: number,
): void {
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      const idx = row * size + col;
      if (!isFunction[idx] && isMasked(mask, row, col)) {
        modules[idx] = modules[idx]! ^ 1;
      }
    }
  }
}

function finderLikePenalty(runHistory: readonly number[]): number {
  const n = runHistory[1]!;
  const core =
    n > 0 &&
    runHistory[2] === n &&
    runHistory[3] === n * 3 &&
    runHistory[4] === n &&
    runHistory[5] === n;
  if (!core) return 0;
  let penalty = 0;
  if (runHistory[0]! >= n * 4 && runHistory[6]! >= n) penalty += 40;
  if (runHistory[6]! >= n * 4 && runHistory[0]! >= n) penalty += 40;
  return penalty;
}

function scoreLine(
  modules: Uint8Array,
  size: number,
  isRow: boolean,
  fixed: number,
): number {
  let penalty = 0;
  let runColor = 0;
  let runLen = 0;
  const history = [0, 0, 0, 0, 0, 0, 0];

  const pushRun = (len: number) => {
    history.pop();
    history.unshift(len);
  };

  for (let i = 0; i < size; i++) {
    const color = isRow
      ? modules[fixed * size + i]!
      : modules[i * size + fixed]!;
    if (i === 0) {
      runColor = color;
      runLen = 1;
    } else if (color === runColor) {
      runLen++;
      if (runLen === 5) penalty += 3;
      else if (runLen > 5) penalty += 1;
    } else {
      pushRun(runLen);
      if (runColor === 0) penalty += finderLikePenalty(history);
      runColor = color;
      runLen = 1;
    }
  }

  if (runColor === 0) {
    pushRun(runLen);
    penalty += finderLikePenalty(history);
  }
  return penalty;
}

function computePenalty(modules: Uint8Array, size: number): number {
  let penalty = 0;

  for (let i = 0; i < size; i++) {
    penalty += scoreLine(modules, size, true, i);
    penalty += scoreLine(modules, size, false, i);
  }

  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const color = modules[r * size + c]!;
      if (
        color === modules[r * size + c + 1] &&
        color === modules[(r + 1) * size + c] &&
        color === modules[(r + 1) * size + c + 1]
      ) {
        penalty += 3;
      }
    }
  }

  let darkCount = 0;
  for (let i = 0; i < modules.length; i++) darkCount += modules[i]!;
  const total = modules.length;
  const k = Math.ceil(Math.abs(darkCount * 20 - total * 10) / total) - 1;
  penalty += Math.max(0, k) * 10;

  return penalty;
}

export function encodeQr(text: string): QrMatrix {
  const payload = new TextEncoder().encode(text);
  const spec = selectVersion(payload.length);
  const size = spec.version * 4 + 17;
  const data = buildDataCodewords(payload, spec);
  const codewords = interleaveCodewords(data, spec);

  const baseModules = new Uint8Array(size * size);
  const isFunction = new Uint8Array(size * size);
  placeFunctionPatterns(baseModules, isFunction, spec, size);
  placeCodewords(baseModules, isFunction, size, codewords);

  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestModules = new Uint8Array(size * size);

  for (let mask = 0; mask < 8; mask++) {
    const candidate = baseModules.slice();
    applyMask(candidate, isFunction, size, mask);
    writeFormatInfo(candidate, isFunction, size, mask);
    const penalty = computePenalty(candidate, size);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestModules = candidate;
    }
  }

  return { version: spec.version, size, modules: bestModules };
}

function pairGlyph(
  topDark: boolean,
  bottomDark: boolean,
  color: boolean,
): string {
  if (color) {
    if (topDark && bottomDark) return "█";
    if (topDark) return "▀";
    if (bottomDark) return "▄";
    return " ";
  }
  if (!topDark && !bottomDark) return "█";
  if (!topDark) return "▀";
  if (!bottomDark) return "▄";
  return " ";
}

export function renderQrTerminal(
  text: string,
  options: { indent?: string; quietZone?: number; color?: boolean } = {},
): string {
  const indent = options.indent ?? "";
  const quietZone = options.quietZone ?? 2;
  const color = options.color ?? true;
  const { size, modules } = encodeQr(text);
  const totalSize = size + quietZone * 2;

  const isDark = (row: number, col: number): boolean => {
    const mr = row - quietZone;
    const mc = col - quietZone;
    if (mr < 0 || mr >= size || mc < 0 || mc >= size) return false;
    return modules[mr * size + mc] === 1;
  };

  const lines: string[] = [];
  for (let row = 0; row < totalSize; row += 2) {
    let line = "";
    for (let col = 0; col < totalSize; col++) {
      const topDark = isDark(row, col);
      const bottomDark = row + 1 < totalSize ? isDark(row + 1, col) : false;
      line += pairGlyph(topDark, bottomDark, color);
    }
    if (color) lines.push(`${indent}\x1b[38;5;16;48;5;231m${line}\x1b[0m`);
    else lines.push(`${indent}${line}`);
  }
  return lines.join("\n");
}
