import type { SocketFactory } from "./rex";

const BYTES_SUBPROTOCOL = "rex.data.bytes.v1";
const DataFrame = { hello: 0x01, welcome: 0x81, reject: 0x82 } as const;
const TICKET_BYTES = 16;
const WELCOME_MIN_BYTES = 32;
const NORMAL_CLOSURE = 1000;

const browserSocket: SocketFactory = (url, protocol) => new WebSocket(url, protocol);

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
  signal?: AbortSignal;
  onProgress?: (received: number) => void;
  makeSocket?: SocketFactory;
};

function abortError(): Error {
  return new DOMException("Download aborted", "AbortError");
}

function mergeChunks(chunks: readonly Uint8Array[], total: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export function downloadBytes(dataUrl: string, ticket: string, options: DownloadBytesOptions = {}): Promise<Uint8Array<ArrayBuffer>> {
  const { maxBytes = Infinity, signal, onProgress, makeSocket = browserSocket } = options;
  if (signal?.aborted) return Promise.reject(abortError());

  return new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
    const hello = new Uint8Array(1 + TICKET_BYTES);
    hello[0] = DataFrame.hello;
    hello.set(Uint8Array.fromBase64(ticket, { alphabet: "base64url" }).subarray(0, TICKET_BYTES), 1);

    const ws = makeSocket(dataUrl, BYTES_SUBPROTOCOL);
    ws.binaryType = "arraybuffer";

    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    let welcomed = false;
    let eofReceived = false;
    let settled = false;

    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
    };

    const finishResolve = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(mergeChunks(chunks, totalBytes));
    };

    const finishReject = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const onAbort = () => {
      try {
        ws.close(NORMAL_CLOSURE);
      } catch {}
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
        if (bytes[0] === DataFrame.welcome && bytes.length >= WELCOME_MIN_BYTES) {
          welcomed = true;
        } else if (bytes[0] === DataFrame.reject) {
          try {
            ws.close(NORMAL_CLOSURE);
          } catch {}
          finishReject(new DownloadError("rejected", `rejected (${bytes[1] ?? 0})`));
        } else {
          try {
            ws.close(NORMAL_CLOSURE);
          } catch {}
          finishReject(new DownloadError("protocol", "unexpected stream response"));
        }
        return;
      }

      if (bytes.length === 0) {
        eofReceived = true;
        return;
      }

      if (totalBytes + bytes.length > maxBytes) {
        try {
          ws.close(NORMAL_CLOSURE);
        } catch {}
        finishReject(new DownloadError("too_large", `file exceeds ${maxBytes} bytes`));
        return;
      }

      chunks.push(bytes);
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
      finishReject(new DownloadError("closed", reason || `stream closed (${code})`));
    };
  });
}
