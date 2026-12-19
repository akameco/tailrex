export type BlockMethod = (
  method: string,
  args: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

export const NEWEST_TEXT_BYTES = 800_000;
const FIRST_PART_BYTES = 4096;
const PART_BYTES = 960_000;
const REPLACED_LEADING_BYTES = /^\uFFFD{1,3}/;

const utf8Encoder = new TextEncoder();
const REPLACEMENT_EXTRA_BYTES = utf8Encoder.encode("\uFFFD").length - 1;

const utf8Length = (text: string) => utf8Encoder.encode(text).length;

export function bytesRead(data: string, startedInsideCharacter: boolean) {
  const replacedBytes = startedInsideCharacter
    ? (data.match(REPLACED_LEADING_BYTES)?.[0].length ?? 0)
    : 0;
  return utf8Length(data) - replacedBytes * REPLACEMENT_EXTRA_BYTES;
}

const dropFirstLine = (text: string) => text.slice(text.indexOf("\n") + 1);

export async function readNewestText(
  blockMethod: BlockMethod,
  limitBytes = NEWEST_TEXT_BYTES,
): Promise<{ text: string; cut: boolean }> {
  const first = await blockMethod("format", {
    format: "text",
    trim: true,
    unwrap: true,
    max_bytes: FIRST_PART_BYTES,
  });
  const firstText = String(first.content ?? "");
  if (!first.id) return { text: firstText, cut: false };

  const start = Math.max(0, Number(first.total ?? 0) - limitBytes);
  const cut = start > 0;
  let text = cut ? "" : firstText;
  let offset = cut ? start : utf8Length(firstText);
  for (;;) {
    const part = await blockMethod("blob_read", {
      id: first.id,
      offset,
      max_bytes: PART_BYTES,
    });
    const data = String(part.data ?? "");
    text += data;
    offset += bytesRead(data, cut && offset === start);
    if (part.eof || !data) break;
  }
  return { text: cut ? dropFirstLine(text) : text, cut };
}
