// Tiny IndexedDB wrapper: books (full text) and meta (position, speed) are kept apart
// so saving your place never rewrites a whole book. Falls back to memory if IDB is blocked.

const DB_NAME = 'quickread';
const memory = { books: new Map(), meta: new Map() };
let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('books', { keyPath: 'id' });
        db.createObjectStore('meta', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
  return dbPromise;
}

async function tx(store, mode, fn) {
  const db = await open();
  if (!db) return fn(null, memory[store]);
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    const req = fn(s);
    if (req) req.onsuccess = () => { result = req.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
  });
}

export const putBook = (book) => tx('books', 'readwrite', (s, m) => (s ? s.put(book) : m.set(book.id, book)));
export const getBook = (id) => tx('books', 'readonly', (s, m) => (s ? s.get(id) : m.get(id)));
export const allBooks = async () =>
  (await tx('books', 'readonly', (s, m) => (s ? s.getAll() : [...m.values()]))) || [];
export const deleteBook = async (id) => {
  await tx('books', 'readwrite', (s, m) => (s ? s.delete(id) : m.delete(id)));
  await tx('meta', 'readwrite', (s, m) => (s ? s.delete(id) : m.delete(id)));
};
export const putMeta = (meta) => tx('meta', 'readwrite', (s, m) => (s ? s.put(meta) : m.set(meta.id, meta)));
export const getMeta = (id) => tx('meta', 'readonly', (s, m) => (s ? s.get(id) : m.get(id)));
export const allMeta = async () =>
  (await tx('meta', 'readonly', (s, m) => (s ? s.getAll() : [...m.values()]))) || [];
