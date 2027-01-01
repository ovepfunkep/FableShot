const databaseName = 'fableshot-native-sources-v1';
const storeName = 'archives';
export const maxBytes = 64 * 1024 * 1024;
const validHash = /^[a-f0-9]{64}$/;

export type NativeSource = { sha256: string; bytes: number };

function storageError(cause: unknown) {
  const quota = cause instanceof DOMException && cause.name === 'QuotaExceededError';
  return new Error(quota ? 'Недостаточно места для оригинала.' : 'Хранилище оригиналов недоступно.', { cause });
}

async function digest(bytes: ArrayBuffer) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function verify(bytes: unknown, sha256: string): Promise<ArrayBuffer> {
  if (!(bytes instanceof ArrayBuffer) || bytes.byteLength === 0 || bytes.byteLength > maxBytes ||
    await digest(bytes) !== sha256) {
    throw new Error('Оригинал повреждён: контрольная сумма или размер не совпадают.');
  }
  return bytes;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(storageError(new Error('IndexedDB unavailable')));
      return;
    }
    const request = indexedDB.open(databaseName, 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Хранилище архивов занято. Закрой другие окна FableShot и повтори.'));
    };
    request.onerror = () => reject(storageError(request.error));
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      if (blocked) database.close();
      else resolve(database);
    };
  });
}

/** Read and optionally add bytes under the same lock. Resolve only when IndexedDB commits. */
async function readOrAdd(sha256: string, bytes?: ArrayBuffer): Promise<unknown> {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = bytes
        ? database.transaction(storeName, 'readwrite', { durability: 'strict' })
        : database.transaction(storeName, 'readonly');
      const store = transaction.objectStore(storeName);
      let stored: unknown;
      let failure: unknown;
      transaction.oncomplete = () => resolve(stored);
      transaction.onabort = () => reject(storageError(failure ?? transaction.error));
      transaction.onerror = event => {
        const request = event.target as IDBRequest | null;
        failure = request?.error ?? transaction.error;
      };
      const request = store.get(sha256);
      request.onsuccess = () => {
        stored = request.result;
        if (stored !== undefined || !bytes) return;
        try {
          store.add(bytes, sha256);
          stored = bytes;
        } catch (error) {
          failure = error;
          transaction.abort();
        }
      };
    });
  } finally {
    database.close();
  }
}

export async function putNativeSource(bytes: Uint8Array): Promise<NativeSource> {
  if (bytes.byteLength === 0) throw new Error('Оригинал пуст.');
  if (bytes.byteLength > maxBytes) throw new Error('Оригинал превышает 64 МБ.');
  // Copy the exact view so caller-side mutations cannot change bytes after hashing.
  const snapshot = new Uint8Array(bytes).buffer;
  const sha256 = await digest(snapshot);
  const stored = await readOrAdd(sha256, snapshot);
  if (stored !== snapshot) await verify(stored, sha256);
  return { sha256, bytes: snapshot.byteLength };
}

export async function getNativeSource(sha256: string): Promise<Uint8Array<ArrayBuffer>> {
  if (!validHash.test(sha256)) throw new Error('Некорректная контрольная сумма.');
  const stored = await readOrAdd(sha256);
  if (stored === undefined) throw new Error('Оригинал отсутствует в хранилище.');
  return new Uint8Array(await verify(stored, sha256));
}

export function validSource(ref: NativeSource) {
  return !!ref && typeof ref.sha256 === 'string' && validHash.test(ref.sha256) &&
    Number.isSafeInteger(ref.bytes) && ref.bytes > 0 && ref.bytes <= maxBytes;
}

// A cancelled form releases its Files without writing them to IndexedDB.
const pending = new WeakMap<NativeSource, File>();
export function stageSource(file: File, sha256: string) {
  const ref = { sha256, bytes: file.size };
  if (!validSource(ref)) throw Error('Нужен непустой файл до 64 МБ.');
  pending.set(ref, file);
  return ref;
}

export async function persistSource(ref: NativeSource) {
  const file = pending.get(ref);
  if (!file) return;
  const stored = await putNativeSource(new Uint8Array(await file.arrayBuffer()));
  if (stored.sha256 !== ref.sha256 || stored.bytes !== ref.bytes) throw Error('Файл изменился. Выберите его заново.');
  pending.delete(ref);
}
