const BLOCK_SIZE = 512;
const NAME_OFFSET = 0;
const NAME_MAX_BYTES = 100;
const MODE_OFFSET = 100;
const UID_OFFSET = 108;
const GID_OFFSET = 116;
const SIZE_OFFSET = 124;
const MTIME_OFFSET = 136;
const CHECKSUM_OFFSET = 148;
const TYPEFLAG_OFFSET = 156;
const MAGIC_OFFSET = 257;
const VERSION_OFFSET = 263;
const PREFIX_OFFSET = 345;
const PREFIX_MAX_BYTES = 155;

const TYPE_REGULAR = 0x30; // '0'
const TYPE_REGULAR_OLD = 0x00; // '\0'
const TYPE_PAX_EXTENDED = 0x78; // 'x'
const TYPE_GNU_LONGNAME = 0x4c; // 'L'

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

function writeAscii(target: Uint8Array, offset: number, value: string): void {
  for (let i = 0; i < value.length; i++)
    target[offset + i] = value.charCodeAt(i);
}

function writeOctal(
  target: Uint8Array,
  offset: number,
  length: number,
  value: number,
): void {
  const octal = Math.max(0, Math.floor(value))
    .toString(8)
    .padStart(length - 1, "0");
  writeAscii(target, offset, octal.slice(-(length - 1)));
  target[offset + length - 1] = 0;
}

function computeChecksum(header: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < BLOCK_SIZE; i++) {
    sum += i >= CHECKSUM_OFFSET && i < CHECKSUM_OFFSET + 8 ? 0x20 : header[i]!;
  }
  return sum;
}

function readCString(
  bytes: Uint8Array,
  offset: number,
  length: number,
): string {
  let end = offset;
  const limit = offset + length;
  while (end < limit && bytes[end] !== 0) end++;
  return decoder.decode(bytes.subarray(offset, end));
}

function readOctal(bytes: Uint8Array, offset: number, length: number): number {
  const raw = readCString(bytes, offset, length).trim();
  if (!raw) return 0;
  const parsed = parseInt(raw, 8);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function isZeroBlock(bytes: Uint8Array, offset: number): boolean {
  const end = offset + BLOCK_SIZE;
  for (let i = offset; i < end; i++) {
    if (bytes[i] !== 0) return false;
  }
  return true;
}

function alignedSize(size: number): number {
  return Math.ceil(size / BLOCK_SIZE) * BLOCK_SIZE;
}

function sanitizeTarPath(name: string): string {
  const normalized = name.replaceAll("\\", "/").replace(/^\/+/, "");
  const segments = normalized
    .split("/")
    .filter(
      (segment) => segment.length > 0 && segment !== "." && segment !== "..",
    );
  return segments.join("/") || "file";
}

function buildPaxRecord(key: string, value: string): Uint8Array {
  const payload = ` ${key}=${value}\n`;
  let total = encoder.encode(`1${payload}`).byteLength;
  while (true) {
    const line = `${total}${payload}`;
    const len = encoder.encode(line).byteLength;
    if (len === total) return encoder.encode(line);
    total = len;
  }
}

function buildHeader(
  nameBytes: Uint8Array,
  prefixBytes: Uint8Array,
  size: number,
  typeflag: number,
  mode: number,
  mtimeSeconds: number,
): Uint8Array {
  const header = new Uint8Array(BLOCK_SIZE);
  header.set(nameBytes.subarray(0, NAME_MAX_BYTES), NAME_OFFSET);
  writeOctal(header, MODE_OFFSET, 8, mode);
  writeOctal(header, UID_OFFSET, 8, 0);
  writeOctal(header, GID_OFFSET, 8, 0);
  writeOctal(header, SIZE_OFFSET, 12, size);
  writeOctal(header, MTIME_OFFSET, 12, mtimeSeconds);
  header.fill(0x20, CHECKSUM_OFFSET, CHECKSUM_OFFSET + 8);
  header[TYPEFLAG_OFFSET] = typeflag;
  writeAscii(header, MAGIC_OFFSET, "ustar\0");
  writeAscii(header, VERSION_OFFSET, "00");
  if (prefixBytes.byteLength > 0) {
    header.set(prefixBytes.subarray(0, PREFIX_MAX_BYTES), PREFIX_OFFSET);
  }
  const checksum = computeChecksum(header);
  const checksumText = checksum.toString(8).padStart(6, "0");
  writeAscii(header, CHECKSUM_OFFSET, checksumText);
  header[CHECKSUM_OFFSET + 6] = 0;
  header[CHECKSUM_OFFSET + 7] = 0x20;
  return header;
}

function parsePaxRecords(data: Uint8Array): Map<string, string> {
  const map = new Map<string, string>();
  let pos = 0;
  while (pos < data.byteLength) {
    const space = data.indexOf(0x20, pos);
    if (space < 0) break;
    const len = parseInt(decoder.decode(data.subarray(pos, space)), 10);
    if (!Number.isFinite(len) || len <= 0 || pos + len > data.byteLength) break;
    const record = decoder.decode(data.subarray(space + 1, pos + len));
    const eq = record.indexOf("=");
    if (eq > 0) {
      const key = record.slice(0, eq);
      const value = record.slice(eq + 1).replace(/\n$/, "");
      map.set(key, value);
    }
    pos += len;
  }
  return map;
}

export type TarEntryInput = {
  name: string;
  bytes: Uint8Array;
  mtimeMs?: number;
};

export type ExtractedTarFile = {
  name: string;
  bytes: Uint8Array<ArrayBuffer>;
};

export function createTarArchive(
  entries: readonly TarEntryInput[],
): Uint8Array<ArrayBuffer> {
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  const push = (chunk: Uint8Array) => {
    chunks.push(chunk);
    totalBytes += chunk.byteLength;
  };

  for (const entry of entries) {
    const cleanPath = sanitizeTarPath(entry.name);
    const fullBytes = encoder.encode(cleanPath);
    const mtimeSeconds = Math.floor((entry.mtimeMs ?? Date.now()) / 1000);
    const needsPax =
      fullBytes.byteLength > NAME_MAX_BYTES ||
      fullBytes.some((byte) => byte >= 0x80);

    if (needsPax) {
      const pax = buildPaxRecord("path", cleanPath);
      const fallbackName = encoder.encode("pax_entry");
      push(
        buildHeader(
          encoder.encode("PaxHeaders/file"),
          new Uint8Array(0),
          pax.byteLength,
          TYPE_PAX_EXTENDED,
          0o644,
          mtimeSeconds,
        ),
      );
      push(pax);
      const paxPad = alignedSize(pax.byteLength) - pax.byteLength;
      if (paxPad > 0) push(new Uint8Array(paxPad));
      push(
        buildHeader(
          fallbackName,
          new Uint8Array(0),
          entry.bytes.byteLength,
          TYPE_REGULAR,
          0o644,
          mtimeSeconds,
        ),
      );
    } else {
      push(
        buildHeader(
          fullBytes,
          new Uint8Array(0),
          entry.bytes.byteLength,
          TYPE_REGULAR,
          0o644,
          mtimeSeconds,
        ),
      );
    }

    if (entry.bytes.byteLength > 0) {
      push(entry.bytes);
      const pad = alignedSize(entry.bytes.byteLength) - entry.bytes.byteLength;
      if (pad > 0) push(new Uint8Array(pad));
    }
  }

  push(new Uint8Array(BLOCK_SIZE * 2));

  const out = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export function extractFirstRegularFileFromTar(
  tarBytes: Uint8Array,
): ExtractedTarFile | null {
  let offset = 0;
  let paxPath: string | null = null;
  let paxSize: number | null = null;
  let gnuLongName: string | null = null;

  while (offset + BLOCK_SIZE <= tarBytes.byteLength) {
    if (isZeroBlock(tarBytes, offset)) break;

    const header = tarBytes.subarray(offset, offset + BLOCK_SIZE);
    offset += BLOCK_SIZE;

    const rawName = readCString(header, NAME_OFFSET, NAME_MAX_BYTES);
    const prefix = readCString(header, PREFIX_OFFSET, PREFIX_MAX_BYTES);
    const headerSize = readOctal(header, SIZE_OFFSET, 12);
    const typeflag = header[TYPEFLAG_OFFSET]!;
    const size = paxSize !== null ? paxSize : headerSize;
    const dataEnd = offset + size;
    if (dataEnd > tarBytes.byteLength) return null;

    const payload = tarBytes.subarray(offset, dataEnd);
    offset += alignedSize(size);

    if (typeflag === TYPE_PAX_EXTENDED) {
      const pax = parsePaxRecords(payload);
      if (pax.has("path")) paxPath = pax.get("path")!;
      if (pax.has("size")) {
        const parsed = parseInt(pax.get("size")!, 10);
        if (Number.isFinite(parsed) && parsed >= 0) paxSize = parsed;
      }
      continue;
    }

    if (typeflag === TYPE_GNU_LONGNAME) {
      gnuLongName = decoder.decode(payload).replace(/\0+$/, "");
      continue;
    }

    const resolvedName =
      paxPath ?? gnuLongName ?? (prefix ? `${prefix}/${rawName}` : rawName);
    paxPath = null;
    paxSize = null;
    gnuLongName = null;

    if (typeflag === TYPE_REGULAR || typeflag === TYPE_REGULAR_OLD) {
      const copy = new Uint8Array(payload.byteLength);
      copy.set(payload);
      return { name: resolvedName, bytes: copy };
    }
  }

  return null;
}
