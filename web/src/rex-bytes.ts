import { buildTicketHello, type SocketFactory } from "./rex";

const BYTES_SUBPROTOCOL = "rex.data.bytes.v1";
const DataFrame = { welcome: 0x81, reject: 0x82 } as const;
const WELCOME_MIN_BYTES = 32;
const NORMAL_CLOSURE = 1000;

const browserSocket: SocketFactory = (url, protocol) =>
  new WebSocket(url, protocol);

export class DownloadError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export type DownloadBytesOptions = {
  maxBytes?: number;
  expectedBytes?: number;
  signal?: AbortSignal;
  onProgress?: (received: number) => void;
  makeSocket?: SocketFactory;
};

function abortError(): Error {
  return new DOMException("Download aborted", "AbortError");
}

function mergeChunks(
  chunks: readonly Uint8Array[],
  total: number,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export function downloadBytes(
  dataUrl: string,
  ticket: string,
  options: DownloadBytesOptions = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const {
    maxBytes = Infinity,
    expectedBytes,
    signal,
    onProgress,
    makeSocket = browserSocket,
  } = options;
  if (signal?.aborted) return Promise.reject(abortError());

  return new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
    const hello = buildTicketHello(ticket);

    const ws = makeSocket(dataUrl, BYTES_SUBPROTOCOL);
    ws.binaryType = "arraybuffer";

    const usePrealloc =
      typeof expectedBytes === "number" &&
      Number.isInteger(expectedBytes) &&
      expectedBytes > 0 &&
      expectedBytes <= maxBytes;
    let preallocated: Uint8Array<ArrayBuffer> | null = usePrealloc
      ? new Uint8Array(expectedBytes)
      : null;
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    let welcomed = false;
    let eofReceived = false;
    let settled = false;

    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
    };

    const finishResolve = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (preallocated) {
        resolve(
          totalBytes === preallocated.length
            ? preallocated
            : preallocated.subarray(0, totalBytes),
        );
        return;
      }
      resolve(mergeChunks(chunks, totalBytes));
    };

    const finishReject = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const onAbort = () => {
      closeQuietly(ws);
      finishReject(abortError());
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    ws.onopen = () => {
      if (settled) return;
      ws.send(hello);
    };

    ws.onmessage = ({ data }) => {
      if (settled) return;
      const bytes = new Uint8Array(data as ArrayBuffer);
      if (!welcomed) {
        if (
          bytes[0] === DataFrame.welcome &&
          bytes.length >= WELCOME_MIN_BYTES
        ) {
          welcomed = true;
        } else if (bytes[0] === DataFrame.reject) {
          closeQuietly(ws);
          finishReject(
            new DownloadError("rejected", `rejected (${bytes[1] ?? 0})`),
          );
        } else {
          closeQuietly(ws);
          finishReject(
            new DownloadError("protocol", "unexpected stream response"),
          );
        }
        return;
      }

      if (bytes.length === 0) {
        eofReceived = true;
        return;
      }

      if (totalBytes + bytes.length > maxBytes) {
        closeQuietly(ws);
        finishReject(
          new DownloadError("too_large", `file exceeds ${maxBytes} bytes`),
        );
        return;
      }

      if (preallocated) {
        if (totalBytes + bytes.length <= preallocated.length) {
          preallocated.set(bytes, totalBytes);
        } else {
          if (totalBytes > 0) chunks.push(preallocated.subarray(0, totalBytes));
          preallocated = null;
          chunks.push(bytes);
        }
      } else {
        chunks.push(bytes);
      }
      totalBytes += bytes.length;
      onProgress?.(totalBytes);
    };

    ws.onerror = () => {
      // Wait for onclose to report final status unless connection never closes cleanly
    };

    ws.onclose = ({ code, reason }) => {
      if (settled) return;
      if (signal?.aborted) {
        finishReject(abortError());
        return;
      }
      if (welcomed && (code === NORMAL_CLOSURE || eofReceived)) {
        finishResolve();
        return;
      }
      finishReject(
        new DownloadError("closed", reason || `stream closed (${code})`),
      );
    };
  });
}

function closeQuietly(ws: WebSocket): boolean {
  try {
    ws.close(NORMAL_CLOSURE);
    return true;
  } catch {
    return false;
  }
}

const UPLOAD_CHUNK_BYTES = 64 * 1024;

export type UploadBytesOptions = {
  signal?: AbortSignal;
  onProgress?: (sent: number, total: number) => void;
  makeSocket?: SocketFactory;
};

export function uploadBytes(
  dataUrl: string,
  ticket: string,
  payload: Uint8Array<ArrayBuffer>,
  options: UploadBytesOptions = {},
): Promise<void> {
  const { signal, onProgress, makeSocket = browserSocket } = options;
  if (signal?.aborted) return Promise.reject(abortError());

  return new Promise<void>((resolve, reject) => {
    const hello = buildTicketHello(ticket);
    const ws = makeSocket(dataUrl, BYTES_SUBPROTOCOL);
    ws.binaryType = "arraybuffer";

    let welcomed = false;
    let settled = false;

    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
    };

    const finishResolve = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const finishReject = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const onAbort = () => {
      closeQuietly(ws);
      finishReject(abortError());
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    ws.onopen = () => {
      if (settled) return;
      ws.send(hello);
    };

    ws.onmessage = ({ data }) => {
      if (settled) return;
      const bytes = new Uint8Array(data as ArrayBuffer);
      if (!welcomed) {
        if (
          bytes[0] === DataFrame.welcome &&
          bytes.length >= WELCOME_MIN_BYTES
        ) {
          welcomed = true;
          try {
            let offset = 0;
            while (offset < payload.byteLength) {
              if (signal?.aborted) {
                onAbort();
                return;
              }
              const end = Math.min(
                offset + UPLOAD_CHUNK_BYTES,
                payload.byteLength,
              );
              ws.send(payload.subarray(offset, end));
              offset = end;
              onProgress?.(offset, payload.byteLength);
            }
            ws.send(new Uint8Array(0));
          } catch (error) {
            closeQuietly(ws);
            finishReject(
              error instanceof Error
                ? error
                : new DownloadError("upload_failed", String(error)),
            );
          }
        } else if (bytes[0] === DataFrame.reject) {
          closeQuietly(ws);
          finishReject(
            new DownloadError("rejected", `rejected (${bytes[1] ?? 0})`),
          );
        } else {
          closeQuietly(ws);
          finishReject(
            new DownloadError("protocol", "unexpected stream response"),
          );
        }
      }
    };

    ws.onerror = () => {};

    ws.onclose = ({ code, reason }) => {
      if (settled) return;
      if (signal?.aborted) {
        finishReject(abortError());
        return;
      }
      if (welcomed && code === NORMAL_CLOSURE) {
        finishResolve();
        return;
      }
      finishReject(
        new DownloadError("closed", reason || `stream closed (${code})`),
      );
    };
  });
}
