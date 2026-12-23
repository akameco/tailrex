import { DATA_URL, blockMethod, type PaneTarget } from "./app";
import { stripGitDiffPrefix } from "./core/file-path";
import { MAX_DOWNLOAD_BYTES, formatByteSize } from "./core/file-preview";
import { extractFirstRegularFileFromTar } from "./core/tar";
import { RexRequestError } from "./rex";
import { DownloadError, downloadBytes } from "./rex-bytes";

export type DownloadedFile = {
  path: string;
  name: string;
  size: number;
  modifiedAt: string;
  version?: string;
  bytes: Uint8Array<ArrayBuffer>;
};

export type FsSelectedItem = {
  kind: string;
  name: string;
  path: string;
  mime?: string;
  size?: number;
  modified_at?: string;
};

type DownloadBeginResult = {
  ticket?: string;
  expires_in_ms?: number;
  not_modified?: boolean;
  path: string;
  name: string;
  size: number;
  modified_at: string;
  version?: string;
};

type FsDownloadBeginResult = {
  ticket?: string;
  expires_in_ms?: number;
  roots: number;
  entries: number;
  size: number;
};

function pathBaseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.pop() ?? path;
}

async function beginDownload(
  target: PaneTarget,
  path: string,
): Promise<DownloadBeginResult> {
  const ref = `download:${crypto.randomUUID()}`;
  return (await blockMethod(target, "download_begin", {
    ref,
    path,
  })) as unknown as DownloadBeginResult;
}

async function beginDownloadWithFallback(
  target: PaneTarget,
  rawPath: string,
): Promise<DownloadBeginResult> {
  try {
    return await beginDownload(target, rawPath);
  } catch (error) {
    if (error instanceof RexRequestError && error.code === "not_found") {
      const stripped = stripGitDiffPrefix(rawPath);
      if (stripped) return await beginDownload(target, stripped);
    }
    throw error;
  }
}

export async function downloadFile(
  target: PaneTarget,
  rawPath: string,
  options: {
    signal?: AbortSignal;
    onProgress?: (received: number, total: number) => void;
  } = {},
): Promise<DownloadedFile> {
  if (options.signal?.aborted)
    throw new DOMException("Download aborted", "AbortError");

  const meta = await beginDownloadWithFallback(target, rawPath);
  if (options.signal?.aborted)
    throw new DOMException("Download aborted", "AbortError");

  if (meta.size > MAX_DOWNLOAD_BYTES) {
    throw new DownloadError(
      "too_large",
      `${formatByteSize(meta.size)} exceeds limit (${formatByteSize(MAX_DOWNLOAD_BYTES)})`,
    );
  }

  if (!meta.ticket) {
    throw new DownloadError("no_ticket", "missing download ticket");
  }

  const bytes = await downloadBytes(DATA_URL, meta.ticket, {
    maxBytes: MAX_DOWNLOAD_BYTES,
    expectedBytes: meta.size,
    signal: options.signal,
    onProgress: (received) => options.onProgress?.(received, meta.size),
  });

  return {
    path: meta.path,
    name: meta.name,
    size: meta.size,
    modifiedAt: meta.modified_at,
    version: meta.version,
    bytes,
  };
}

export async function downloadFsFile(
  target: PaneTarget,
  rawPath: string,
  options: {
    signal?: AbortSignal;
    onProgress?: (received: number, total: number) => void;
  } = {},
): Promise<DownloadedFile> {
  if (options.signal?.aborted)
    throw new DOMException("Download aborted", "AbortError");

  const ref = `download:${crypto.randomUUID()}`;
  const meta = (await blockMethod(target, "download_begin", {
    ref,
    paths: [rawPath],
    recursive: false,
  })) as unknown as FsDownloadBeginResult;
  if (options.signal?.aborted)
    throw new DOMException("Download aborted", "AbortError");

  if (meta.size > MAX_DOWNLOAD_BYTES) {
    throw new DownloadError(
      "too_large",
      `${formatByteSize(meta.size)} exceeds limit (${formatByteSize(MAX_DOWNLOAD_BYTES)})`,
    );
  }
  if (!meta.ticket) {
    throw new DownloadError("no_ticket", "missing download ticket");
  }

  const maxTarBytes = MAX_DOWNLOAD_BYTES + 1024 * 1024;
  const tarBytes = await downloadBytes(DATA_URL, meta.ticket, {
    maxBytes: maxTarBytes,
    signal: options.signal,
    onProgress: (received) => options.onProgress?.(received, meta.size),
  });
  const extracted = extractFirstRegularFileFromTar(tarBytes);
  if (!extracted) {
    throw new DownloadError("empty_archive", "could not read downloaded file");
  }

  const name = pathBaseName(extracted.name || rawPath);
  return {
    path: rawPath,
    name,
    size: extracted.bytes.byteLength,
    modifiedAt: "",
    bytes: extracted.bytes,
  };
}

export async function getSelectedFsItem(
  target: PaneTarget,
): Promise<FsSelectedItem | null> {
  const result = (await blockMethod(target, "selected", {})) as {
    items?: FsSelectedItem[] | null;
  };
  const first = result?.items?.[0];
  if (!first || typeof first.path !== "string") return null;
  return first;
}
