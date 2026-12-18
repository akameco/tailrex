import { CELL_WORDS, HEADER_WORDS, type Frame } from "./vt";

const DATABASE = "rex-web";
const STORE = "last-frame";
const KEY = "current";
const FRAME_FORMAT = 1;

type SavedFrame = { format: number; blockId: string; frame: Frame };

export function isDrawable(frame: Frame | null | undefined): frame is Frame {
  if (!frame || !(frame.words instanceof Uint32Array) || !frame.cursor) return false;
  const { cols, rows } = frame;
  return Number.isInteger(cols) && Number.isInteger(rows) && cols > 0 && rows > 0 && frame.words.length >= HEADER_WORDS + cols * rows * CELL_WORDS;
}

const settled = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

async function openStore(mode: IDBTransactionMode) {
  const opening = indexedDB.open(DATABASE, 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
  const database = await settled(opening);
  return { database, store: database.transaction(STORE, mode).objectStore(STORE) };
}

export async function saveLastFrame(blockId: string, frame: Frame) {
  const { database, store } = await openStore("readwrite");
  await settled(store.put({ format: FRAME_FORMAT, blockId, frame } satisfies SavedFrame, KEY)).finally(() => database.close());
}

export async function loadLastFrame(blockId: string): Promise<Frame | null> {
  const { database, store } = await openStore("readonly");
  const saved = await settled<SavedFrame | undefined>(store.get(KEY)).finally(() => database.close());
  return saved?.format === FRAME_FORMAT && saved.blockId === blockId && isDrawable(saved.frame) ? saved.frame : null;
}
