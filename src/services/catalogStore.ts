import type {DiagramCacheStats, MasterCatalogIndex, PlatePin} from '../types/catalog';
import {
  createEmptyMasterIndex,
  mergeMasterIndexes,
  resolveCatalogAssetUrl,
  resolveIndexUrl,
  validateMasterIndex,
} from './searchLogic';

const DB_NAME = 'md_catalogos_2r_db';
const DB_VERSION = 2;
const STORE_INDEX = 'indexStore';
const STORE_DIAGRAMS = 'diagramCache';
const STORE_PINS = 'platePins';
const MASTER_KEY = 'master';
const CATALOG_RESET_EPOCH_KEY = 'md_catalogos_2r_reset_epoch';
const CATALOG_RESET_EPOCH = '2026-12-30_clean_start';

interface CachedDiagramRecord {
  key: string;
  blob: Blob;
  bytes: number;
  lastAccessedAt: number;
  pinned?: boolean;
}

const MAX_MEMORY_URLS = 400;
const TOUCH_THROTTLE_MS = 60_000;

let dbPromise: Promise<IDBDatabase> | null = null;
const objectUrlMemory = new Map<string, string>();
const lastTouchMemory = new Map<string, number>();
let bytesByKeyCache: Map<string, number> | null = null;
let bytesTotalCache = 0;

function getMemoryUrl(key: string): string | undefined {
  const url = objectUrlMemory.get(key);
  if (!url) return undefined;
  // Move to most-recently-used position
  objectUrlMemory.delete(key);
  objectUrlMemory.set(key, url);
  return url;
}

function setMemoryUrl(key: string, url: string): void {
  const existing = objectUrlMemory.get(key);
  if (existing && existing !== url) {
    try {
      URL.revokeObjectURL(existing);
    } catch {
      // ignore
    }
  }
  objectUrlMemory.delete(key);
  objectUrlMemory.set(key, url);
  while (objectUrlMemory.size > MAX_MEMORY_URLS) {
    const oldestKey = objectUrlMemory.keys().next().value;
    if (oldestKey === undefined) break;
    const oldestUrl = objectUrlMemory.get(oldestKey);
    objectUrlMemory.delete(oldestKey);
    if (oldestUrl) {
      try {
        URL.revokeObjectURL(oldestUrl);
      } catch {
        // ignore
      }
    }
  }
}

function recordCachedBytes(key: string, bytes: number): void {
  if (!bytesByKeyCache) return;
  const prev = bytesByKeyCache.get(key) || 0;
  bytesByKeyCache.set(key, bytes);
  bytesTotalCache += bytes - prev;
}

function removeCachedBytes(key: string): void {
  if (!bytesByKeyCache) return;
  const prev = bytesByKeyCache.get(key);
  if (prev !== undefined) {
    bytesTotalCache = Math.max(0, bytesTotalCache - prev);
    bytesByKeyCache.delete(key);
  }
}

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB no disponible en este navegador.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_INDEX)) {
        db.createObjectStore(STORE_INDEX);
      }
      if (!db.objectStoreNames.contains(STORE_DIAGRAMS)) {
        const store = db.createObjectStore(STORE_DIAGRAMS, {keyPath: 'key'});
        store.createIndex('lastAccessedAt', 'lastAccessedAt', {unique: false});
      }
      if (!db.objectStoreNames.contains(STORE_PINS)) {
        db.createObjectStore(STORE_PINS);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('No se pudo abrir IndexedDB.'));
  });
  return dbPromise;
}

export async function getStoredMasterIndex(): Promise<MasterCatalogIndex | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_INDEX, 'readonly');
      const req = tx.objectStore(STORE_INDEX).get(MASTER_KEY);
      req.onsuccess = () => {
        if (!req.result) {
          resolve(null);
          return;
        }
        try {
          resolve(validateMasterIndex(req.result));
        } catch {
          resolve(null);
        }
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function saveMasterIndex(index: MasterCatalogIndex): Promise<MasterCatalogIndex> {
  const validated = validateMasterIndex(index);
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_INDEX, 'readwrite');
    tx.objectStore(STORE_INDEX).put(validated, MASTER_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('No se pudo guardar el índice en IndexedDB.'));
  });
  return validated;
}

export async function fetchAndStoreIndexFromUrl(baseUrlOrJsonUrl: string): Promise<MasterCatalogIndex> {
  const indexUrl = resolveIndexUrl(baseUrlOrJsonUrl);
  const res = await fetch(indexUrl, {cache: 'no-cache'});
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} al leer ${indexUrl}`);
  }
  const raw = await res.json();
  const validated = validateMasterIndex(raw);
  await saveMasterIndex(validated);
  return validated;
}

export async function mergeCatalogIntoIndex(
  existing: MasterCatalogIndex | null,
  rawIncoming: unknown,
): Promise<{merged: MasterCatalogIndex; addedCount: number; updatedCount: number}> {
  const incoming = validateMasterIndex(rawIncoming);
  const result = mergeMasterIndexes(existing, incoming);
  await saveMasterIndex(result.merged);
  return result;
}

/**
 * Persists locally extracted WebP blobs (cover + plates) directly into IndexedDB
 * so imported catalogs work offline immediately without requiring a server upload.
 */
export async function saveImportedAssetsToCache(
  baseUrl: string,
  assets: Map<string, Blob>,
): Promise<number> {
  if (assets.size === 0) return 0;
  const db = await openDb();
  const now = Date.now();
  let saved = 0;

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_DIAGRAMS, 'readwrite');
    const store = tx.objectStore(STORE_DIAGRAMS);
    for (const [relPath, blob] of assets.entries()) {
      const key = resolveCatalogAssetUrl(baseUrl, relPath);
      const rec: CachedDiagramRecord = {
        key,
        blob,
        bytes: blob.size,
        lastAccessedAt: now,
        pinned: true,
      };
      store.put(rec);
      lastTouchMemory.set(key, now);
      recordCachedBytes(key, blob.size);
      // Invalidate any stale in-memory URL for re-imported catalog plates
      const prevUrl = objectUrlMemory.get(key);
      if (prevUrl) {
        try {
          URL.revokeObjectURL(prevUrl);
        } catch {
          // ignore
        }
        objectUrlMemory.delete(key);
      }
      saved += 1;
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('No se pudieron guardar las láminas en IndexedDB.'));
  });

  return saved;
}

async function pruneDiagramCacheLru(maxBytes: number): Promise<void> {
  try {
    const db = await openDb();
    const records: CachedDiagramRecord[] = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_DIAGRAMS, 'readonly');
      const req = tx.objectStore(STORE_DIAGRAMS).getAll();
      req.onsuccess = () => resolve((req.result as CachedDiagramRecord[]) || []);
      req.onerror = () => reject(req.error);
    });

    let totalBytes = records.reduce((sum, r) => sum + (r.bytes || 0), 0);
    if (totalBytes <= maxBytes) return;

    // Never evict locally imported PDF assets (they have no remote server copy)
    const evictable = records
      .filter((r) => !r.pinned)
      .sort((a, b) => (a.lastAccessedAt || 0) - (b.lastAccessedAt || 0));
    const toDelete: string[] = [];
    for (const rec of evictable) {
      if (totalBytes <= maxBytes) break;
      toDelete.push(rec.key);
      totalBytes -= rec.bytes || 0;
    }

    if (!toDelete.length) return;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_DIAGRAMS, 'readwrite');
      const store = tx.objectStore(STORE_DIAGRAMS);
      for (const k of toDelete) {
        store.delete(k);
        removeCachedBytes(k);
        lastTouchMemory.delete(k);
        const memUrl = objectUrlMemory.get(k);
        if (memUrl) {
          URL.revokeObjectURL(memUrl);
          objectUrlMemory.delete(k);
        }
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore pruning errors silently
  }
}

export async function getDiagramCacheStats(maxMb: number): Promise<DiagramCacheStats> {
  const maxBytes = Math.max(10, maxMb) * 1024 * 1024;
  if (bytesByKeyCache) {
    return {count: bytesByKeyCache.size, bytes: bytesTotalCache, maxBytes};
  }
  try {
    const db = await openDb();
    const map = new Map<string, number>();
    let total = 0;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_DIAGRAMS, 'readonly');
      const req = tx.objectStore(STORE_DIAGRAMS).openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          resolve();
          return;
        }
        const rec = cursor.value as CachedDiagramRecord;
        const size = rec?.bytes || 0;
        map.set(rec.key, size);
        total += size;
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
    bytesByKeyCache = map;
    bytesTotalCache = total;
    return {count: map.size, bytes: total, maxBytes};
  } catch {
    return {count: 0, bytes: 0, maxBytes};
  }
}

export async function clearDiagramCache(): Promise<void> {
  for (const url of objectUrlMemory.values()) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  }
  objectUrlMemory.clear();
  lastTouchMemory.clear();
  bytesByKeyCache = new Map();
  bytesTotalCache = 0;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_DIAGRAMS, 'readwrite');
    tx.objectStore(STORE_DIAGRAMS).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('No se pudo limpiar la caché de diagramas.'));
  });
}

/**
 * Clears all stored catalogs, cached WebP diagrams, and plate pins to start from a clean slate.
 */
export async function resetAllCatalogData(): Promise<MasterCatalogIndex> {
  for (const url of objectUrlMemory.values()) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  }
  objectUrlMemory.clear();
  lastTouchMemory.clear();
  bytesByKeyCache = new Map();
  bytesTotalCache = 0;

  const empty = createEmptyMasterIndex();
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_INDEX, STORE_DIAGRAMS, STORE_PINS], 'readwrite');
    tx.objectStore(STORE_INDEX).put(empty, MASTER_KEY);
    tx.objectStore(STORE_DIAGRAMS).clear();
    tx.objectStore(STORE_PINS).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('No se pudieron limpiar los catálogos.'));
  });
  return empty;
}

/**
 * Runs a one-time clean-slate reset per epoch so previously cached catalogs
 * in existing browsers/PWAs are purged automatically once.
 */
export async function ensureCleanCatalogEpoch(): Promise<boolean> {
  try {
    if (localStorage.getItem(CATALOG_RESET_EPOCH_KEY) === CATALOG_RESET_EPOCH) {
      return false;
    }
  } catch {
    return false;
  }
  try {
    await resetAllCatalogData();
    try {
      localStorage.setItem(CATALOG_RESET_EPOCH_KEY, CATALOG_RESET_EPOCH);
    } catch {
      // ignore storage errors
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Checks leading magic bytes of a Blob so corrupt/truncated or raw FlateDecode
 * buffers mistakenly stored with an image MIME type are never handed to <img>.
 */
export async function isSupportedImageBlob(blob: Blob): Promise<boolean> {
  if (!blob || blob.size < 12) return false;
  try {
    const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    // WebP: RIFF....WEBP
    if (
      head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46 &&
      head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50
    ) {
      return true;
    }
    // JPEG: FF D8 FF
    if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return true;
    // PNG: 89 50 4E 47
    if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return true;
    // GIF: GIF8
    if (head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x38) return true;
    return false;
  } catch {
    return false;
  }
}

export async function evictDiagramFromCache(baseUrl: string, imagePath: string): Promise<void> {
  if (!imagePath) return;
  const cacheKey = resolveCatalogAssetUrl(baseUrl, imagePath);
  const memUrl = objectUrlMemory.get(cacheKey);
  if (memUrl) {
    try {
      URL.revokeObjectURL(memUrl);
    } catch {
      // ignore
    }
    objectUrlMemory.delete(cacheKey);
  }
  lastTouchMemory.delete(cacheKey);
  removeCachedBytes(cacheKey);
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_DIAGRAMS, 'readwrite');
      tx.objectStore(STORE_DIAGRAMS).delete(cacheKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

export async function getCachedDiagramObjectUrl(
  baseUrl: string,
  imagePath: string,
  maxMb: number,
): Promise<{url: string; fromCache: boolean}> {
  const cacheKey = resolveCatalogAssetUrl(baseUrl, imagePath);
  const existingMem = getMemoryUrl(cacheKey);
  if (existingMem) {
    void touchDiagramAccess(cacheKey);
    return {url: existingMem, fromCache: true};
  }

  // Try IndexedDB cache first
  try {
    const db = await openDb();
    const record: CachedDiagramRecord | undefined = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_DIAGRAMS, 'readonly');
      const req = tx.objectStore(STORE_DIAGRAMS).get(cacheKey);
      req.onsuccess = () => resolve(req.result as CachedDiagramRecord | undefined);
      req.onerror = () => reject(req.error);
    });
    if (record?.blob) {
      if (await isSupportedImageBlob(record.blob)) {
        const objUrl = URL.createObjectURL(record.blob);
        setMemoryUrl(cacheKey, objUrl);
        recordCachedBytes(cacheKey, record.bytes || record.blob.size);
        void touchDiagramAccess(cacheKey);
        return {url: objUrl, fromCache: true};
      }
      // Purge corrupt cached blob so it doesn't break rendering repeatedly
      await evictDiagramFromCache(baseUrl, imagePath);
    }
  } catch {
    // Fall through to network fetch
  }

  // Fetch WebP on demand and cache in IndexedDB with LRU cap
  const res = await fetch(cacheKey);
  if (!res.ok) {
    throw new Error(
      res.status === 404
        ? 'No se encontró la imagen de esta lámina en el dispositivo. Si fue importada desde Drive, vuelve a importarla en Ajustes → Reimportar / Sincronizar.'
        : `No se pudo cargar el diagrama (${res.status}).`,
    );
  }
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html')) {
    throw new Error(
      'No se encontró la imagen de esta lámina en el dispositivo ni en el servidor. Vuelve a importar este PDF desde Ajustes.',
    );
  }
  const blob = await res.blob();
  if (!(await isSupportedImageBlob(blob))) {
    const firstByte = blob.size > 0 ? new Uint8Array(await blob.slice(0, 1).arrayBuffer())[0] : 0;
    if (firstByte === 0x3c) {
      throw new Error(
        'No se encontró la imagen de esta lámina en el dispositivo ni en el servidor. Vuelve a importar este PDF desde Ajustes.',
      );
    }
    throw new Error('La imagen recibida no es válida o está dañada. Vuelve a importar el PDF desde Ajustes.');
  }
  const objUrl = URL.createObjectURL(blob);
  setMemoryUrl(cacheKey, objUrl);

  try {
    const db = await openDb();
    const now = Date.now();
    const rec: CachedDiagramRecord = {
      key: cacheKey,
      blob,
      bytes: blob.size,
      lastAccessedAt: now,
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_DIAGRAMS, 'readwrite');
      tx.objectStore(STORE_DIAGRAMS).put(rec);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    lastTouchMemory.set(cacheKey, now);
    recordCachedBytes(cacheKey, blob.size);
    const maxBytes = Math.max(10, maxMb) * 1024 * 1024;
    if (!bytesByKeyCache || bytesTotalCache > maxBytes) {
      await pruneDiagramCacheLru(maxBytes);
    }
  } catch {
    // Non-fatal: still return live object URL
  }

  return {url: objUrl, fromCache: false};
}

async function touchDiagramAccess(key: string): Promise<void> {
  const now = Date.now();
  const prev = lastTouchMemory.get(key) || 0;
  if (now - prev < TOUCH_THROTTLE_MS) return;
  lastTouchMemory.set(key, now);
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_DIAGRAMS, 'readwrite');
      const store = tx.objectStore(STORE_DIAGRAMS);
      const getReq = store.get(key);
      getReq.onsuccess = () => {
        const rec = getReq.result as CachedDiagramRecord | undefined;
        if (rec) {
          rec.lastAccessedAt = now;
          store.put(rec);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

export async function getPlatePins(plateId: string): Promise<PlatePin[]> {
  if (!plateId) return [];
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_PINS, 'readonly');
      const req = tx.objectStore(STORE_PINS).get(plateId);
      req.onsuccess = () => resolve(Array.isArray(req.result) ? (req.result as PlatePin[]) : []);
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

export async function savePlatePins(plateId: string, pins: PlatePin[]): Promise<void> {
  if (!plateId) return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PINS, 'readwrite');
      const store = tx.objectStore(STORE_PINS);
      if (pins.length === 0) {
        store.delete(plateId);
      } else {
        store.put(pins, plateId);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Non-fatal: pins remain active in session state
  }
}

export async function getCachedDiagramKeys(): Promise<Set<string>> {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_DIAGRAMS, 'readonly');
      const req = tx.objectStore(STORE_DIAGRAMS).getAllKeys();
      req.onsuccess = () => {
        const keys = Array.isArray(req.result) ? req.result.map(String) : [];
        resolve(new Set(keys));
      };
      req.onerror = () => resolve(new Set());
    });
  } catch {
    return new Set();
  }
}

/**
 * Returns an object URL from memory or IndexedDB without issuing a network request.
 */
export async function getCachedBlobUrlIfPresent(
  baseUrl: string,
  imagePath: string,
): Promise<string | null> {
  if (!imagePath) return null;
  const cacheKey = resolveCatalogAssetUrl(baseUrl, imagePath);
  const mem = getMemoryUrl(cacheKey);
  if (mem) return mem;
  try {
    const db = await openDb();
    const record: CachedDiagramRecord | undefined = await new Promise((resolve) => {
      const tx = db.transaction(STORE_DIAGRAMS, 'readonly');
      const req = tx.objectStore(STORE_DIAGRAMS).get(cacheKey);
      req.onsuccess = () => resolve(req.result as CachedDiagramRecord | undefined);
      req.onerror = () => resolve(undefined);
    });
    if (record?.blob) {
      if (await isSupportedImageBlob(record.blob)) {
        const objUrl = URL.createObjectURL(record.blob);
        setMemoryUrl(cacheKey, objUrl);
        recordCachedBytes(cacheKey, record.bytes || record.blob.size);
        return objUrl;
      }
      await evictDiagramFromCache(baseUrl, imagePath);
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Returns the raw validated Blob from IndexedDB without allocating an object URL.
 * Ideal for bulk ZIP export with minimal memory overhead.
 */
export async function getDiagramBlobIfPresent(
  baseUrl: string,
  imagePath: string,
): Promise<Blob | null> {
  if (!imagePath) return null;
  const cacheKey = resolveCatalogAssetUrl(baseUrl, imagePath);
  try {
    const db = await openDb();
    const record: CachedDiagramRecord | undefined = await new Promise((resolve) => {
      const tx = db.transaction(STORE_DIAGRAMS, 'readonly');
      const req = tx.objectStore(STORE_DIAGRAMS).get(cacheKey);
      req.onsuccess = () => resolve(req.result as CachedDiagramRecord | undefined);
      req.onerror = () => resolve(undefined);
    });
    if (record?.blob && (await isSupportedImageBlob(record.blob))) {
      return record.blob;
    }
    return null;
  } catch {
    return null;
  }
}

export interface PrefetchProgress {
  done: number;
  total: number;
  skipped: number;
  failed: number;
  bytesDownloaded: number;
}

export async function prefetchAllCatalogAssets(
  baseUrl: string,
  assetPaths: string[],
  options: {
    signal?: AbortSignal;
    concurrency?: number;
    onProgress?: (progress: PrefetchProgress) => void;
  } = {},
): Promise<PrefetchProgress & {cancelled: boolean}> {
  const {signal, concurrency = 6, onProgress} = options;
  const total = assetPaths.length;
  const cachedKeys = await getCachedDiagramKeys();

  const missing: {relPath: string; key: string}[] = [];
  let skipped = 0;
  for (const relPath of assetPaths) {
    const key = resolveCatalogAssetUrl(baseUrl, relPath);
    if (cachedKeys.has(key)) {
      skipped += 1;
    } else {
      missing.push({relPath, key});
    }
  }

  let done = skipped;
  let failed = 0;
  let bytesDownloaded = 0;
  let cancelled = false;
  let lastEmitTs = 0;

  const emit = (force = false) => {
    const now = performance.now();
    if (!force && now - lastEmitTs < 110 && done < total) return;
    lastEmitTs = now;
    onProgress?.({done, total, skipped, failed, bytesDownloaded});
  };
  emit(true);

  if (missing.length === 0) {
    return {done, total, skipped, failed, bytesDownloaded, cancelled: false};
  }

  const db = await openDb();
  let cursor = 0;

  const worker = async () => {
    while (cursor < missing.length) {
      if (signal?.aborted) {
        cancelled = true;
        return;
      }
      const item = missing[cursor++];
      try {
        const res = await fetch(item.key, {signal});
        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        if (!res.ok || contentType.includes('text/html')) {
          failed += 1;
        } else {
          const blob = await res.blob();
          if (!(await isSupportedImageBlob(blob))) {
            failed += 1;
          } else {
            const now = Date.now();
            const rec: CachedDiagramRecord = {
              key: item.key,
              blob,
              bytes: blob.size,
              lastAccessedAt: now,
            };
            await new Promise<void>((resolve, reject) => {
              const tx = db.transaction(STORE_DIAGRAMS, 'readwrite');
              tx.objectStore(STORE_DIAGRAMS).put(rec);
              tx.oncomplete = () => resolve();
              tx.onerror = () => reject(tx.error);
            });
            lastTouchMemory.set(item.key, now);
            recordCachedBytes(item.key, blob.size);
            bytesDownloaded += blob.size;
          }
        }
      } catch (err: any) {
        if (signal?.aborted || err?.name === 'AbortError') {
          cancelled = true;
          return;
        }
        failed += 1;
      }
      done += 1;
      emit(false);
    }
  };

  const workers: Promise<void>[] = [];
  const workerCount = Math.min(concurrency, missing.length);
  for (let i = 0; i < workerCount; i++) {
    workers.push(worker());
  }
  await Promise.all(workers);
  emit(true);

  return {done, total, skipped, failed, bytesDownloaded, cancelled};
}
