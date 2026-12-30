import type {CatalogMeta} from '../types/catalog';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';

export interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  size?: number;
  modifiedTime?: string;
  parents?: string[];
  shared?: boolean;
  /** Relative subfolder path when discovered via recursive scan (empty for root folder files) */
  folderPath?: string;
}

function isValidDriveId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{3,}$/.test(id);
}

export class DriveAuthError extends Error {
  constructor(message = 'La sesión de Google Drive expiró. Vuelve a iniciar sesión.') {
    super(message);
    this.name = 'DriveAuthError';
  }
}

function slugSimple(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/_[0-9a-f]{8}$/i, '')
    .replace(/_+es$/i, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
}

/**
 * Extracts a Google Drive folder ID from either a full Drive URL or a raw ID string.
 */
export function parseDriveFolderId(input: string): string {
  const trimmed = (input || '').trim();
  if (!trimmed) return '';

  // Direct folder URL: https://drive.google.com/drive/u/0/folders/<ID>?usp=...
  const mFolder = trimmed.match(/\/folders\/([a-zA-Z0-9_-]{10,})/);
  if (mFolder) return mFolder[1];

  // Query param URL: https://drive.google.com/open?id=<ID>
  const mIdParam = trimmed.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
  if (mIdParam) return mIdParam[1];

  // Raw Drive ID
  if (/^[a-zA-Z0-9_-]{10,}$/.test(trimmed)) return trimmed;

  return '';
}

/**
 * Checks if a PDF filename in Drive likely corresponds to an already-loaded 2R catalog.
 */
export function findMatchingLoadedCatalog(
  fileName: string,
  catalogs: CatalogMeta[],
): CatalogMeta | undefined {
  const stem = fileName.replace(/\.pdf$/i, '');
  const slug = slugSimple(stem);
  if (!slug) return undefined;

  for (const cat of catalogs) {
    const catSlug = slugSimple(cat.id);
    const nameSlug = slugSimple(cat.name);
    if (slug === catSlug || slug === nameSlug) return cat;
    if (catSlug.length >= 6 && (slug.includes(catSlug) || catSlug.includes(slug))) return cat;
    if (nameSlug.length >= 6 && (slug.includes(nameSlug) || nameSlug.includes(slug))) return cat;
  }
  return undefined;
}

/**
 * Chooses the best shared folder to auto-open:
 * - if there is exactly 1 shared folder, return it immediately
 * - if multiple exist, return the single match whose name strongly hints at 2R catalogs
 */
export function pickPreferredSharedFolder(folders: DriveFileItem[]): DriveFileItem | undefined {
  if (folders.length === 0) return undefined;
  if (folders.length === 1) return folders[0];

  const catalogHint = /cat[aá]log|refacc|\b2r\b|\bmcl\b|bajaj|moto|despiece/i;
  const matches = folders.filter((f) => catalogHint.test(f.name));
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    // Prefer the most recently modified catalog-like folder
    return [...matches].sort((a, b) =>
      String(b.modifiedTime || '').localeCompare(String(a.modifiedTime || '')),
    )[0];
  }
  return undefined;
}

function escapeDriveQueryValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/**
 * Builds the Drive v3 folder query. Explicitly prioritizes parentId over sharedWithMe
 * so drilling into a shared folder lists its own subfolders instead of My Drive root.
 */
export function buildDriveFolderQuery(
  options: {parentId?: string; sharedWithMe?: boolean; search?: string} = {},
): string {
  const {parentId, sharedWithMe, search} = options;
  const clauses: string[] = [
    "mimeType = 'application/vnd.google-apps.folder'",
    'trashed = false',
  ];

  const cleanSearch = (search || '').trim();
  if (cleanSearch) {
    clauses.push(`name contains '${escapeDriveQueryValue(cleanSearch)}'`);
  } else if (parentId) {
    clauses.push(`'${escapeDriveQueryValue(parentId)}' in parents`);
  } else if (sharedWithMe) {
    clauses.push('sharedWithMe = true');
  } else {
    clauses.push("'root' in parents");
  }

  return clauses.join(' and ');
}

async function driveFetchJson(
  url: string,
  accessToken: string,
  signal?: AbortSignal,
): Promise<any> {
  const res = await fetch(url, {
    headers: {Authorization: `Bearer ${accessToken}`},
    signal,
  });
  if (res.status === 401) {
    throw new DriveAuthError();
  }
  if (!res.ok) {
    let detail = '';
    try {
      const errJson = await res.json();
      detail = errJson?.error?.message || '';
    } catch {
      // ignore
    }
    throw new Error(detail || `Error de Google Drive (HTTP ${res.status}).`);
  }
  return res.json();
}

export async function getDriveFolderMeta(
  accessToken: string,
  folderId: string,
  signal?: AbortSignal,
): Promise<DriveFileItem> {
  if (!isValidDriveId(folderId)) {
    throw new Error('ID de carpeta de Drive inválido.');
  }
  const params = new URLSearchParams({
    fields: 'id,name,mimeType,parents,shortcutDetails',
    supportsAllDrives: 'true',
  });
  const data = await driveFetchJson(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(folderId)}?${params.toString()}`,
    accessToken,
    signal,
  );
  // Follow folder shortcuts transparently if shared via shortcut
  if (
    data?.mimeType === 'application/vnd.google-apps.shortcut' &&
    data?.shortcutDetails?.targetId
  ) {
    return getDriveFolderMeta(accessToken, String(data.shortcutDetails.targetId), signal);
  }
  return data as DriveFileItem;
}

export async function listDriveFolders(
  accessToken: string,
  options: {parentId?: string; sharedWithMe?: boolean; search?: string; signal?: AbortSignal} = {},
): Promise<DriveFileItem[]> {
  const {parentId, sharedWithMe, search, signal} = options;
  const query = buildDriveFolderQuery({parentId, sharedWithMe, search});

  const params = new URLSearchParams({
    q: query,
    fields: 'files(id,name,mimeType,modifiedTime,parents,shared),nextPageToken',
    orderBy: 'folder,name',
    pageSize: '100',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });

  const data = await driveFetchJson(
    `${DRIVE_API_BASE}/files?${params.toString()}`,
    accessToken,
    signal,
  );
  return Array.isArray(data?.files) ? (data.files as DriveFileItem[]) : [];
}

/**
 * Lists all non-trashed PDF files inside the specified Google Drive folder (handles pagination).
 */
export async function listDrivePdfsInFolder(
  accessToken: string,
  folderId: string,
  signal?: AbortSignal,
): Promise<DriveFileItem[]> {
  const out: DriveFileItem[] = [];
  let pageToken: string | undefined;

  do {
    const params = new URLSearchParams({
      q: `'${escapeDriveQueryValue(folderId)}' in parents and mimeType = 'application/pdf' and trashed = false`,
      fields: 'files(id,name,mimeType,size,modifiedTime),nextPageToken',
      orderBy: 'name',
      pageSize: '100',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    });
    if (pageToken) {
      params.set('pageToken', pageToken);
    }

    const data = await driveFetchJson(
      `${DRIVE_API_BASE}/files?${params.toString()}`,
      accessToken,
      signal,
    );
    const files = Array.isArray(data?.files) ? data.files : [];
    for (const f of files) {
      out.push({
        id: String(f.id),
        name: String(f.name || 'catalogo.pdf'),
        mimeType: String(f.mimeType || 'application/pdf'),
        size: f.size !== undefined ? Number(f.size) : undefined,
        modifiedTime: f.modifiedTime ? String(f.modifiedTime) : undefined,
      });
    }
    pageToken = data?.nextPageToken ? String(data.nextPageToken) : undefined;
  } while (pageToken);

  return out;
}

/**
 * Recursively lists PDF files inside a Drive folder and its subfolders (including shortcuts).
 * Deduplicates by target file ID and protects against circular shortcuts.
 */
export async function listDrivePdfsRecursive(
  accessToken: string,
  rootFolderId: string,
  options: {maxDepth?: number; signal?: AbortSignal} = {},
): Promise<DriveFileItem[]> {
  const maxDepth = options.maxDepth ?? 4;
  const signal = options.signal;
  const visitedFolders = new Set<string>();
  const seenFileIds = new Set<string>();
  const results: DriveFileItem[] = [];

  const queue: Array<{id: string; path: string; depth: number}> = [
    {id: rootFolderId, path: '', depth: 0},
  ];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visitedFolders.has(current.id)) continue;
    visitedFolders.add(current.id);

    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({
        q: `'${escapeDriveQueryValue(current.id)}' in parents and trashed = false and (mimeType = 'application/pdf' or mimeType = 'application/vnd.google-apps.folder' or mimeType = 'application/vnd.google-apps.shortcut')`,
        fields: 'files(id,name,mimeType,size,modifiedTime,shortcutDetails),nextPageToken',
        orderBy: 'folder,name',
        pageSize: '100',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
      });
      if (pageToken) {
        params.set('pageToken', pageToken);
      }

      const data = await driveFetchJson(
        `${DRIVE_API_BASE}/files?${params.toString()}`,
        accessToken,
        signal,
      );
      const files = Array.isArray(data?.files) ? data.files : [];
      for (const f of files) {
        let id = String(f.id);
        let mime = String(f.mimeType || '');
        const name = String(f.name || 'catalogo.pdf');

        if (mime === 'application/vnd.google-apps.shortcut' && f.shortcutDetails?.targetId) {
          id = String(f.shortcutDetails.targetId);
          mime = String(f.shortcutDetails.targetMimeType || '');
        }

        if (mime === 'application/pdf') {
          if (seenFileIds.has(id)) continue;
          seenFileIds.add(id);
          results.push({
            id,
            name: name.toLowerCase().endsWith('.pdf') ? name : `${name}.pdf`,
            mimeType: 'application/pdf',
            size: f.size !== undefined ? Number(f.size) : undefined,
            modifiedTime: f.modifiedTime ? String(f.modifiedTime) : undefined,
            folderPath: current.path || undefined,
          });
        } else if (
          mime === 'application/vnd.google-apps.folder' &&
          current.depth < maxDepth &&
          !visitedFolders.has(id)
        ) {
          const nextPath = current.path ? `${current.path} / ${name}` : name;
          queue.push({id, path: nextPath, depth: current.depth + 1});
        }
      }

      pageToken = data?.nextPageToken ? String(data.nextPageToken) : undefined;
    } while (pageToken);
  }

  return results.sort((a, b) => {
    const pCmp = String(a.folderPath || '').localeCompare(String(b.folderPath || ''), 'es');
    if (pCmp !== 0) return pCmp;
    return a.name.localeCompare(b.name, 'es');
  });
}

/**
 * Downloads the raw binary bytes of a PDF file from Google Drive.
 */
export async function downloadDrivePdfBytes(
  accessToken: string,
  fileId: string,
  signal?: AbortSignal,
  timeoutMs = 60000,
): Promise<Uint8Array> {
  if (!isValidDriveId(fileId)) {
    throw new Error('ID de archivo de Drive inválido.');
  }
  const localAbort = new AbortController();
  let timedOut = false;
  const onParentAbort = () => localAbort.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) throw new DOMException('Descarga cancelada.', 'AbortError');
    signal.addEventListener('abort', onParentAbort, {once: true});
  }
  const timer = setTimeout(() => {
    timedOut = true;
    localAbort.abort();
  }, timeoutMs);

  try {
    const res = await fetch(
      `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
      {
        headers: {Authorization: `Bearer ${accessToken}`},
        signal: localAbort.signal,
      },
    );
    if (res.status === 401) {
      throw new DriveAuthError();
    }
    if (!res.ok) {
      throw new Error(`No se pudo descargar el archivo desde Drive (HTTP ${res.status}).`);
    }
    const buf = await res.arrayBuffer();
    return new Uint8Array(buf);
  } catch (err: any) {
    if (timedOut) {
      throw new Error('Tiempo de espera agotado al descargar de Drive.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (signal) {
      signal.removeEventListener('abort', onParentAbort);
    }
  }
}
