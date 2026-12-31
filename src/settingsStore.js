// Persistent Thugware settings in IndexedDB (database "Thugware").
//
// One record per module (key = the module's button title):
//   { enabled: boolean, settings: { ...primitives }, updatedAt: number }
//
// The "Thugware" database must survive every wipe/spoof in the bundle:
// identity.isProtectedDb() keeps it out of identity.wipeAll (clean rejoin) and
// ClearAllFingerprints skips it as well. Nothing else in Thugware deletes IDB.

export const DB_NAME = "Thugware";
const DB_VERSION = 1;
const STORE = "modules";

let dbPromise = null;

function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
        try {
            if (typeof indexedDB === "undefined") { resolve(null); return; }
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = () => {
                try {
                    const db = req.result;
                    if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
                } catch (e) { /* ignore */ }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
            req.onblocked = () => resolve(null);
        } catch (e) { resolve(null); }
    });
    return dbPromise;
}

/** { [moduleTitle]: {enabled, settings, updatedAt} } for every stored module. */
export async function loadAll() {
    const db = await openDb();
    if (!db) return {};
    return new Promise((resolve) => {
        const out = {};
        try {
            const tx = db.transaction(STORE, "readonly");
            const req = tx.objectStore(STORE).openCursor();
            req.onsuccess = () => {
                const cur = req.result;
                if (cur) { out[cur.key] = cur.value; cur.continue(); }
            };
            tx.oncomplete = () => resolve(out);
            tx.onerror = () => resolve(out);
            tx.onabort = () => resolve(out);
        } catch (e) { resolve(out); }
    });
}

/** Put one module record (key = module title). Resolves true/false. */
export async function saveModule(name, record) {
    const db = await openDb();
    if (!db) return false;
    return new Promise((resolve) => {
        try {
            const tx = db.transaction(STORE, "readwrite");
            tx.objectStore(STORE).put(record, name);
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
            tx.onabort = () => resolve(false);
        } catch (e) { resolve(false); }
    });
}

/** Delete every stored module record (Reset Settings). Resolves true/false. */
export async function clearAll() {
    const db = await openDb();
    if (!db) return false;
    return new Promise((resolve) => {
        try {
            const tx = db.transaction(STORE, "readwrite");
            tx.objectStore(STORE).clear();
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
            tx.onabort = () => resolve(false);
        } catch (e) { resolve(false); }
    });
}

export default { DB_NAME, loadAll, saveModule, clearAll };
