import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import type {User} from 'firebase/auth';
import {
  clearDriveAccessToken,
  driveSignOut,
  googleDriveSignIn,
  initDriveAuth,
} from '../services/driveAuth';
import {
  downloadDrivePdfBytes,
  DriveAuthError,
  findMatchingLoadedCatalog,
  getDriveFolderMeta,
  listDriveFolders,
  listDrivePdfsRecursive,
  parseDriveFolderId,
  pickPreferredSharedFolder,
  type DriveFileItem,
} from '../services/driveClient';
import {extractCatalogFromPdfBytes, inferMetaFromFilename} from '../services/pdfCatalogParser';
import {formatBytes} from '../services/searchLogic';
import type {MasterCatalogIndex} from '../types/catalog';

const LS_LAST_FOLDER_KEY = 'md2r_drive_last_folder';
const LS_AUTO_IMPORT_KEY = 'md2r_drive_auto_import';

type RowStatus = 'pending' | 'loaded' | 'downloading' | 'extracting' | 'imported' | 'error';
type QueueFilter = 'all' | 'pending' | 'errors';

interface QueueRowState {
  status: RowStatus;
  detail?: string;
  catalogLabel?: string;
}

interface SavedFolderRef {
  id: string;
  name: string;
}

function readSavedFolder(): SavedFolderRef | null {
  try {
    const raw = localStorage.getItem(LS_LAST_FOLDER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.id === 'string' && parsed.id.trim()) {
      return {id: parsed.id.trim(), name: String(parsed.name || 'Carpeta compartida')};
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function saveLastFolder(folder: SavedFolderRef | null): void {
  try {
    if (!folder) {
      localStorage.removeItem(LS_LAST_FOLDER_KEY);
    } else {
      localStorage.setItem(LS_LAST_FOLDER_KEY, JSON.stringify({id: folder.id, name: folder.name}));
    }
  } catch {
    // ignore storage errors
  }
}

function readAutoImportPref(): boolean {
  try {
    const raw = localStorage.getItem(LS_AUTO_IMPORT_KEY);
    if (raw === null) return true;
    return raw === '1';
  } catch {
    return true;
  }
}

function saveAutoImportPref(enabled: boolean): void {
  try {
    localStorage.setItem(LS_AUTO_IMPORT_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

interface DriveImportPanelProps {
  index: MasterCatalogIndex;
  catalogBaseUrl: string;
  onImportExtractedBundle: (
    bundle: MasterCatalogIndex,
    assets: Map<string, Blob>,
  ) => Promise<void>;
  onExportMasterIndex: () => void;
  notify: (msg: string) => void;
}

interface Breadcrumb {
  id: string;
  name: string;
}

export const DriveImportPanel: React.FC<DriveImportPanelProps> = ({
  index,
  catalogBaseUrl: _catalogBaseUrl,
  onImportExtractedBundle,
  onExportMasterIndex,
  notify,
}) => {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [signingIn, setSigningIn] = useState(false);
  const [authNotice, setAuthNotice] = useState('');

  // Drive navigation state (default to Shared folders for catalog imports)
  const [sourceTab, setSourceTab] = useState<'my_drive' | 'shared'>('shared');
  const [breadcrumbs, setBreadcrumbs] = useState<Breadcrumb[]>([
    {id: 'shared', name: 'Compartidas conmigo'},
  ]);
  const [folderUrlInput, setFolderUrlInput] = useState('');
  const [folders, setFolders] = useState<DriveFileItem[]>([]);
  const [loadingFolders, setLoadingFolders] = useState(false);
  const [selectedFolder, setSelectedFolder] = useState<DriveFileItem | null>(null);
  const [savedFolder, setSavedFolder] = useState<SavedFolderRef | null>(() => readSavedFolder());
  const [autoImport, setAutoImport] = useState<boolean>(() => readAutoImportPref());
  const [pdfs, setPdfs] = useState<DriveFileItem[]>([]);
  const [loadingPdfs, setLoadingPdfs] = useState(false);
  const [driveError, setDriveError] = useState('');
  const [queueFilter, setQueueFilter] = useState<QueueFilter>('all');

  // Selection & batch execution state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [rowStates, setRowStates] = useState<Record<string, QueueRowState>>({});
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchSummary, setBatchSummary] = useState<{
    done: number;
    total: number;
    currentName: string;
    plateDone: number;
    plateTotal: number;
    imported: number;
    failed: number;
    cancelled: boolean;
  } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const localPdfInputRef = useRef<HTMLInputElement | null>(null);
  const autoCheckedSessionRef = useRef<string | null>(null);
  const indexCatalogsRef = useRef(index.catalogs);
  useEffect(() => {
    indexCatalogsRef.current = index.catalogs;
  }, [index.catalogs]);

  useEffect(() => {
    const unsub = initDriveAuth(
      (signedInUser, accessToken) => {
        setUser(signedInUser);
        setToken(accessToken);
        setCheckingAuth(false);
      },
      () => {
        setUser(null);
        setToken(null);
        setCheckingAuth(false);
      },
    );
    return unsub;
  }, []);

  const handleAuthExpired = useCallback(() => {
    clearDriveAccessToken();
    setToken(null);
    setUser(null);
    autoCheckedSessionRef.current = null;
    setAuthNotice('Tu sesión de Google Drive expiró. Inicia sesión nuevamente para continuar.');
  }, []);

  const handleToggleAutoImport = (checked: boolean) => {
    setAutoImport(checked);
    saveAutoImportPref(checked);
    notify(
      checked
        ? 'Carga automática activada para PDFs pendientes.'
        : 'Carga automática pausada: podrás elegir los PDFs manualmente.',
    );
  };

  const handleSignIn = async () => {
    setSigningIn(true);
    setAuthNotice('');
    setDriveError('');
    try {
      const res = await googleDriveSignIn();
      autoCheckedSessionRef.current = null;
      setUser(res.user);
      setToken(res.accessToken);
      notify(`Conectado a Google Drive (${res.user.email || 'cuenta Google'})`);
    } catch (err: any) {
      const code = err?.code || '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setAuthNotice('Inicio de sesión cancelado.');
      } else if (code === 'auth/popup-blocked') {
        setAuthNotice('El navegador bloqueó la ventana de Google. Permite ventanas emergentes e intenta de nuevo.');
      } else {
        setAuthNotice(err?.message || 'No se pudo conectar con Google Drive.');
      }
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    abortRef.current?.abort();
    await driveSignOut();
    autoCheckedSessionRef.current = null;
    setUser(null);
    setToken(null);
    setFolders([]);
    setPdfs([]);
    setSelectedFolder(null);
    setSelectedIds(new Set());
    setRowStates({});
    setDriveError('');
    notify('Sesión de Google Drive cerrada.');
  };

  const runBatchImport = useCallback(
    async (activeToken: string, queue: DriveFileItem[], isAuto: boolean) => {
      if (!activeToken || queue.length === 0) return;

      const controller = new AbortController();
      abortRef.current = controller;
      setBatchRunning(true);

      if (isAuto) {
        notify(`Cargando automáticamente ${queue.length} catálogo(s) pendiente(s) desde Drive…`);
      }

      let imported = 0;
      let failed = 0;
      let cancelled = false;

      setBatchSummary({
        done: 0,
        total: queue.length,
        currentName: queue[0].name,
        plateDone: 0,
        plateTotal: 0,
        imported: 0,
        failed: 0,
        cancelled: false,
      });

      for (let i = 0; i < queue.length; i++) {
        if (controller.signal.aborted) {
          cancelled = true;
          break;
        }
        // Yield to UI between files so progress bar and Cancel button stay responsive
        await new Promise<void>((r) => setTimeout(r, 0));

        const file = queue[i];
        setRowStates((prev) => ({
          ...prev,
          [file.id]: {status: 'downloading', detail: 'Descargando de Drive…'},
        }));
        setBatchSummary({
          done: i,
          total: queue.length,
          currentName: file.name,
          plateDone: 0,
          plateTotal: 0,
          imported,
          failed,
          cancelled: false,
        });

        try {
          const bytes = await downloadDrivePdfBytes(activeToken, file.id, controller.signal, 60000);
          setRowStates((prev) => ({
            ...prev,
            [file.id]: {status: 'extracting', detail: 'Analizando PDF…'},
          }));

          const extracted = await extractCatalogFromPdfBytes(bytes, file.name, {
            signal: controller.signal,
            onProgress: (plateDone, plateTotal) => {
              setRowStates((prev) => ({
                ...prev,
                [file.id]: {
                  status: 'extracting',
                  detail: `Lámina ${plateDone}/${plateTotal}`,
                },
              }));
              setBatchSummary({
                done: i,
                total: queue.length,
                currentName: file.name,
                plateDone,
                plateTotal,
                imported,
                failed,
                cancelled: false,
              });
            },
          });

          await onImportExtractedBundle(extracted.bundle, extracted.assets);
          imported += 1;
          const imgNote =
            extracted.imagesExtractedCount < extracted.catalogMeta.plateCount
              ? ` · ${extracted.imagesExtractedCount}/${extracted.catalogMeta.plateCount} img.`
              : '';
          setRowStates((prev) => ({
            ...prev,
            [file.id]: {
              status: 'imported',
              detail: `${extracted.catalogMeta.plateCount} lám. · ${extracted.catalogMeta.partCount} pzas.${imgNote}`,
              catalogLabel: extracted.catalogMeta.name,
            },
          }));
        } catch (err: any) {
          if (controller.signal.aborted || err?.name === 'AbortError') {
            cancelled = true;
            setRowStates((prev) => ({
              ...prev,
              [file.id]: {status: 'pending', detail: 'Cancelado'},
            }));
            break;
          }
          if (err instanceof DriveAuthError) {
            handleAuthExpired();
            cancelled = true;
            break;
          }
          failed += 1;
          setRowStates((prev) => ({
            ...prev,
            [file.id]: {
              status: 'error',
              detail: err?.message || 'Error al procesar el PDF',
            },
          }));
        }

        setBatchSummary({
          done: i + 1,
          total: queue.length,
          currentName: file.name,
          plateDone: 0,
          plateTotal: 0,
          imported,
          failed,
          cancelled: false,
        });
      }

      setBatchSummary((prev) =>
        prev
          ? {
              ...prev,
              done: cancelled ? prev.done : queue.length,
              imported,
              failed,
              cancelled,
            }
          : null,
      );
      setBatchRunning(false);
      abortRef.current = null;

      if (cancelled) {
        notify(`Importación pausada: ${imported} catálogo(s) agregado(s).`);
      } else if (failed > 0) {
        notify(`Listo con avisos: ${imported} importado(s), ${failed} con error.`);
      } else {
        notify(`¡Automatización completa! ${imported} catálogo(s) 2R agregado(s).`);
      }
    },
    [handleAuthExpired, notify, onImportExtractedBundle],
  );

  const loadFolderChildren = useCallback(
    async (
      activeToken: string,
      tab: 'my_drive' | 'shared',
      parentId?: string,
    ): Promise<DriveFileItem[]> => {
      setLoadingFolders(true);
      setDriveError('');
      try {
        const list = await listDriveFolders(activeToken, {
          parentId: parentId || (tab === 'my_drive' ? 'root' : undefined),
          sharedWithMe: tab === 'shared' && !parentId,
        });
        setFolders(list);
        return list;
      } catch (err: any) {
        if (err instanceof DriveAuthError) {
          handleAuthExpired();
        } else {
          setDriveError(err?.message || 'No se pudieron listar las carpetas.');
        }
        return [];
      } finally {
        setLoadingFolders(false);
      }
    },
    [handleAuthExpired],
  );

  const loadPdfsInFolder = useCallback(
    async (
      activeToken: string,
      folder: DriveFileItem,
      options: {remember?: boolean; allowAutoImport?: boolean} = {},
    ) => {
      const {remember = true, allowAutoImport = true} = options;
      setSelectedFolder(folder);
      if (remember) {
        const ref = {id: folder.id, name: folder.name};
        saveLastFolder(ref);
        setSavedFolder(ref);
      }
      setLoadingPdfs(true);
      setDriveError('');
      setRowStates({});
      setBatchSummary(null);
      setQueueFilter('all');
      try {
        const list = await listDrivePdfsRecursive(activeToken, folder.id, {maxDepth: 4});
        setPdfs(list);
        // Auto-select only PDFs that are not yet loaded
        const pendingFiles = list.filter(
          (f) => !findMatchingLoadedCatalog(f.name, indexCatalogsRef.current),
        );
        setSelectedIds(new Set(pendingFiles.map((f) => f.id)));
        setLoadingPdfs(false);

        if (allowAutoImport && autoImport && pendingFiles.length > 0 && !abortRef.current) {
          await runBatchImport(activeToken, pendingFiles, true);
        } else if (pendingFiles.length === 0 && list.length > 0) {
          notify(`Todos los ${list.length} catálogo(s) de «${folder.name}» ya están cargados.`);
        }
      } catch (err: any) {
        setLoadingPdfs(false);
        if (err instanceof DriveAuthError) {
          handleAuthExpired();
        } else {
          setDriveError(err?.message || 'No se pudieron leer los PDFs de la carpeta.');
        }
      }
    },
    [autoImport, handleAuthExpired, notify, runBatchImport],
  );

  // Automatic startup on sign-in: reopen remembered folder OR auto-detect shared folder
  useEffect(() => {
    if (!token) return;
    if (autoCheckedSessionRef.current === token) return;
    autoCheckedSessionRef.current = token;

    void (async () => {
      const remembered = readSavedFolder();
      if (remembered) {
        try {
          const meta = await getDriveFolderMeta(token, remembered.id);
          setBreadcrumbs([
            {id: 'shared', name: 'Compartidas conmigo'},
            {id: meta.id, name: meta.name},
          ]);
          await loadFolderChildren(token, 'shared', meta.id);
          await loadPdfsInFolder(token, meta, {remember: true, allowAutoImport: true});
          return;
        } catch (err: any) {
          if (err instanceof DriveAuthError) {
            handleAuthExpired();
            return;
          }
          // Saved folder is no longer reachable — clear and auto-discover in Shared
          saveLastFolder(null);
          setSavedFolder(null);
        }
      }

      const sharedFolders = await loadFolderChildren(token, 'shared');
      const preferred = pickPreferredSharedFolder(sharedFolders);
      if (preferred) {
        setSourceTab('shared');
        setBreadcrumbs([
          {id: 'shared', name: 'Compartidas conmigo'},
          {id: preferred.id, name: preferred.name},
        ]);
        await loadFolderChildren(token, 'shared', preferred.id);
        await loadPdfsInFolder(token, preferred, {remember: true, allowAutoImport: true});
      }
    })();
  }, [token, handleAuthExpired, loadFolderChildren, loadPdfsInFolder]);

  const handleSwitchSourceTab = (tab: 'my_drive' | 'shared') => {
    setSourceTab(tab);
    setBreadcrumbs([
      tab === 'my_drive'
        ? {id: 'root', name: 'Mi unidad'}
        : {id: 'shared', name: 'Compartidas conmigo'},
    ]);
    if (token) {
      void loadFolderChildren(token, tab, tab === 'my_drive' ? 'root' : undefined);
    }
  };

  const handleEnterFolder = (folder: DriveFileItem) => {
    setBreadcrumbs((prev) => [...prev, {id: folder.id, name: folder.name}]);
    if (token) {
      void loadFolderChildren(token, sourceTab, folder.id);
      void loadPdfsInFolder(token, folder, {remember: true, allowAutoImport: true});
    }
  };

  const handleBreadcrumbClick = (idx: number) => {
    const target = breadcrumbs[idx];
    setBreadcrumbs((prev) => prev.slice(0, idx + 1));
    if (!token) return;

    if (target.id === 'root' || target.id === 'shared') {
      void loadFolderChildren(token, target.id === 'root' ? 'my_drive' : 'shared');
    } else {
      void loadFolderChildren(token, sourceTab, target.id);
      void loadPdfsInFolder(
        token,
        {
          id: target.id,
          name: target.name,
          mimeType: 'application/vnd.google-apps.folder',
        },
        {remember: true, allowAutoImport: false},
      );
    }
  };

  const handleOpenFolderByUrl = async () => {
    if (!token) return;
    const folderId = parseDriveFolderId(folderUrlInput);
    if (!folderId) {
      setDriveError('Pega un enlace válido de carpeta de Google Drive o su ID.');
      return;
    }
    setDriveError('');
    setLoadingPdfs(true);
    try {
      const meta = await getDriveFolderMeta(token, folderId);
      setBreadcrumbs([{id: meta.id, name: meta.name}]);
      await loadFolderChildren(token, sourceTab, meta.id);
      await loadPdfsInFolder(token, meta, {remember: true, allowAutoImport: true});
    } catch (err: any) {
      setLoadingPdfs(false);
      if (err instanceof DriveAuthError) {
        handleAuthExpired();
      } else {
        setDriveError(
          err?.message ||
            'No se pudo abrir esa carpeta. Verifica que exista y que la cuenta conectada tenga permiso.',
        );
      }
    }
  };

  const handleForgetSavedFolder = () => {
    saveLastFolder(null);
    setSavedFolder(null);
    notify('Se quitó la carpeta predeterminada.');
  };

  const loadedCount = useMemo(
    () => pdfs.filter((f) => Boolean(findMatchingLoadedCatalog(f.name, index.catalogs))).length,
    [pdfs, index.catalogs],
  );
  const errorItems = useMemo(
    () =>
      pdfs
        .filter((f) => rowStates[f.id]?.status === 'error')
        .map((f) => ({file: f, reason: rowStates[f.id]?.detail || 'Error desconocido'})),
    [pdfs, rowStates],
  );
  const pendingCount = pdfs.length - loadedCount;

  const visiblePdfs = useMemo(() => {
    if (queueFilter === 'errors') {
      return pdfs.filter((f) => rowStates[f.id]?.status === 'error');
    }
    if (queueFilter === 'pending') {
      return pdfs.filter((f) => {
        const st = rowStates[f.id]?.status;
        if (st === 'imported') return false;
        if (st === 'error' || st === 'downloading' || st === 'extracting' || st === 'pending') {
          return true;
        }
        return !findMatchingLoadedCatalog(f.name, index.catalogs);
      });
    }
    return pdfs;
  }, [pdfs, queueFilter, rowStates, index.catalogs]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectPendingOnly = () => {
    const next = new Set<string>();
    for (const f of pdfs) {
      if (!findMatchingLoadedCatalog(f.name, index.catalogs)) {
        next.add(f.id);
      }
    }
    setSelectedIds(next);
  };

  const selectAll = () => setSelectedIds(new Set(pdfs.map((f) => f.id)));
  const selectNone = () => setSelectedIds(new Set());

  const handleImportSelected = async () => {
    if (!token || batchRunning) return;
    const queue = pdfs.filter((f) => selectedIds.has(f.id));
    if (queue.length === 0) {
      notify('Selecciona al menos un PDF para importar.');
      return;
    }
    await runBatchImport(token, queue, false);
  };

  const handleRetryErrors = async () => {
    if (!token || batchRunning || errorItems.length === 0) return;
    await runBatchImport(
      token,
      errorItems.map((e) => e.file),
      false,
    );
  };

  const handleLocalPdfFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0 || batchRunning) return;

    const controller = new AbortController();
    abortRef.current = controller;
    setBatchRunning(true);

    let imported = 0;
    let failed = 0;
    let cancelled = false;

    for (let i = 0; i < files.length; i++) {
      if (controller.signal.aborted) {
        cancelled = true;
        break;
      }
      await new Promise<void>((r) => setTimeout(r, 0));
      const file = files[i];
      setBatchSummary({
        done: i,
        total: files.length,
        currentName: file.name,
        plateDone: 0,
        plateTotal: 0,
        imported,
        failed,
        cancelled: false,
      });
      try {
        const buf = await file.arrayBuffer();
        const extracted = await extractCatalogFromPdfBytes(new Uint8Array(buf), file.name, {
          signal: controller.signal,
          onProgress: (plateDone, plateTotal) => {
            setBatchSummary({
              done: i,
              total: files.length,
              currentName: file.name,
              plateDone,
              plateTotal,
              imported,
              failed,
              cancelled: false,
            });
          },
        });
        await onImportExtractedBundle(extracted.bundle, extracted.assets);
        imported += 1;
      } catch (err: any) {
        if (controller.signal.aborted || err?.name === 'AbortError') {
          cancelled = true;
          break;
        }
        failed += 1;
        notify(`Error en ${file.name}: ${err?.message || 'formato no reconocido'}`);
      }
    }

    setBatchSummary({
      done: cancelled ? imported + failed : files.length,
      total: files.length,
      currentName: '',
      plateDone: 0,
      plateTotal: 0,
      imported,
      failed,
      cancelled,
    });
    setBatchRunning(false);
    abortRef.current = null;
    if (imported > 0) {
      notify(`Importados desde tu equipo: ${imported} catálogo(s)${failed > 0 ? `, ${failed} con error` : ''}.`);
    }
  };

  const overallPct =
    batchSummary && batchSummary.total > 0
      ? Math.min(
          100,
          Math.round(
            ((batchSummary.done +
              (batchSummary.plateTotal > 0
                ? batchSummary.plateDone / batchSummary.plateTotal
                : 0)) /
              batchSummary.total) *
              100,
          ),
        )
      : 0;

  return (
    <section id="drive-importer" className="card drive-card">
      <div className="sec-head">
        <div>
          <h2 className="sec-title">Automatización Google Drive (PDFs 2R)</h2>
          <p className="drive-sub">
            Detecta automáticamente tu carpeta compartida de Drive (incluidas subcarpetas), extrae las láminas y diagramas en WebP y carga los catálogos pendientes al índice local.
          </p>
        </div>
        <span className={`badge ${token ? 'b-ok' : 'b-info'}`}>
          {token ? 'Drive conectado' : 'Listo para conectar'}
        </span>
      </div>

      {/* Signed-out view */}
      {!checkingAuth && !token && (
        <div className="drive-connect-box">
          <div className="drive-connect-info">
            <div className="drive-connect-title">Conecta tu cuenta de Google Drive</div>
            <p className="drive-connect-desc">
              Inicia sesión con tu cuenta de Google para abrir tu carpeta de catálogos o carpetas compartidas e importar los PDFs en modo solo lectura, sin modificar ni borrar archivos.
            </p>
            {authNotice && (
              <div className="drive-notice" role="alert">
                {authNotice}
              </div>
            )}
          </div>
          <div className="drive-connect-actions">
            <button
              type="button"
              className="gsi-material-button"
              onClick={() => void handleSignIn()}
              disabled={signingIn}
            >
              <div className="gsi-material-button-state" />
              <div className="gsi-material-button-content-wrapper">
                <div className="gsi-material-button-icon">
                  <svg
                    version="1.1"
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 48 48"
                    style={{display: 'block'}}
                    aria-hidden="true"
                  >
                    <path
                      fill="#EA4335"
                      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                    />
                    <path
                      fill="#4285F4"
                      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                    />
                    <path
                      fill="#34A853"
                      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                    />
                    <path fill="none" d="M0 0h48v48H0z" />
                  </svg>
                </div>
                <span className="gsi-material-button-contents">
                  {signingIn ? 'Conectando…' : 'Sign in with Google'}
                </span>
              </div>
            </button>
            <button
              type="button"
              className="btn btn-sec btn-sm"
              disabled={batchRunning}
              onClick={() => localPdfInputRef.current?.click()}
            >
              O subir PDFs locales
            </button>
          </div>
        </div>
      )}

      {checkingAuth && (
        <div className="subcard">
          <div className="skeleton" style={{height: '18px', width: '55%', marginBottom: '6px'}} />
          <div className="skeleton" style={{height: '36px', width: '210px'}} />
        </div>
      )}

      {/* Signed-in view */}
      {token && (
        <div className="drive-workspace">
          {/* Account strip */}
          <div className="drive-account-bar">
            <div className="drive-account-meta">
              <span className="drive-account-dot" aria-hidden="true" />
              <span>
                Cuenta conectada: <strong>{user?.email || 'Google Drive'}</strong>
              </span>
            </div>
            <div className="drive-account-actions">
              <button
                type="button"
                className="btn btn-sec btn-sm"
                disabled={batchRunning}
                onClick={() => void handleSignIn()}
              >
                Cambiar cuenta
              </button>
              <button
                type="button"
                className="btn btn-sec btn-sm"
                disabled={batchRunning}
                onClick={() => void handleSignOut()}
              >
                Desconectar
              </button>
            </div>
          </div>

          {/* Automation toggle & remembered folder */}
          <div className="drive-auto-row">
            <label className="drive-auto-toggle">
              <input
                type="checkbox"
                checked={autoImport}
                onChange={(e) => handleToggleAutoImport(e.target.checked)}
              />
              <span>Importar automáticamente PDFs pendientes al abrir la carpeta</span>
            </label>
            {savedFolder && (
              <div className="drive-saved-tag">
                <span>Carpeta fija: <strong>{savedFolder.name}</strong></span>
                <button
                  type="button"
                  className="drive-bc-btn"
                  disabled={batchRunning}
                  onClick={handleForgetSavedFolder}
                >
                  Cambiar
                </button>
              </div>
            )}
          </div>

          {/* Paste folder URL / ID */}
          <div className="drive-url-row">
            <div style={{flex: 1, minWidth: 0}}>
              <label htmlFor="driveFolderUrl" className="field-lbl">
                Pegar enlace o ID de carpeta de Google Drive (opcional)
              </label>
              <input
                id="driveFolderUrl"
                type="text"
                className="inp mono"
                style={{fontSize: '12.5px'}}
                placeholder="https://drive.google.com/drive/folders/1AbC..."
                value={folderUrlInput}
                onChange={(e) => setFolderUrlInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleOpenFolderByUrl();
                  }
                }}
              />
            </div>
            <button
              type="button"
              className="btn btn-pri"
              disabled={loadingPdfs || batchRunning}
              onClick={() => void handleOpenFolderByUrl()}
            >
              Abrir carpeta
            </button>
          </div>

          {driveError && (
            <div className="drive-notice" role="alert">
              {driveError}
            </div>
          )}

          {/* Folder browser */}
          <div className="subcard drive-browser">
            <div className="drive-browser-head">
              <div className="seg-tabs" role="tablist" aria-label="Origen en Google Drive">
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceTab === 'shared'}
                  className={`seg-tab${sourceTab === 'shared' ? ' active' : ''}`}
                  onClick={() => handleSwitchSourceTab('shared')}
                >
                  Compartidas
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceTab === 'my_drive'}
                  className={`seg-tab${sourceTab === 'my_drive' ? ' active' : ''}`}
                  onClick={() => handleSwitchSourceTab('my_drive')}
                >
                  Mi unidad
                </button>
              </div>

              <nav className="drive-breadcrumbs" aria-label="Ruta de carpetas">
                {breadcrumbs.map((bc, idx) => (
                  <React.Fragment key={`${bc.id}-${idx}`}>
                    {idx > 0 && <span className="drive-bc-sep">/</span>}
                    <button
                      type="button"
                      className={`drive-bc-btn${idx === breadcrumbs.length - 1 ? ' is-current' : ''}`}
                      onClick={() => handleBreadcrumbClick(idx)}
                    >
                      {bc.name}
                    </button>
                  </React.Fragment>
                ))}
              </nav>
            </div>

            {loadingFolders ? (
              <div className="drive-folders-loading">
                <div className="skeleton" style={{height: '32px', width: '100%'}} />
                <div className="skeleton" style={{height: '32px', width: '100%'}} />
              </div>
            ) : folders.length === 0 ? (
              <p className="drive-empty-note">
                No hay subcarpetas adicionales aquí. Revisa los PDFs detectados abajo o cambia de carpeta.
              </p>
            ) : (
              <div className="drive-folder-grid">
                {folders.map((folder) => (
                  <button
                    key={folder.id}
                    type="button"
                    className={`drive-folder-chip${selectedFolder?.id === folder.id ? ' is-active' : ''}`}
                    onClick={() => handleEnterFolder(folder)}
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <path d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2z" />
                    </svg>
                    <span>{folder.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* PDF queue inside selected folder (including subfolders) */}
          {selectedFolder && (
            <div className="subcard drive-queue">
              <div className="drive-queue-head">
                <div>
                  <h3 className="drive-queue-title">
                    PDFs en «{selectedFolder.name}»
                  </h3>
                  <div className="drive-queue-stats tabular-nums">
                    {loadingPdfs
                      ? 'Escaneando carpeta y subcarpetas…'
                      : `${pdfs.length} PDF(s) · ${loadedCount} ya cargado(s) · ${pendingCount} pendiente(s)${errorItems.length > 0 ? ` · ${errorItems.length} con error` : ''}`}
                  </div>
                </div>
                <div className="drive-queue-tools">
                  {batchRunning ? (
                    <button
                      type="button"
                      className="btn btn-red btn-sm"
                      onClick={() => abortRef.current?.abort()}
                    >
                      Cancelar importación
                    </button>
                  ) : (
                    <>
                      {pdfs.length > 0 && (
                        <button
                          type="button"
                          className="btn btn-pri btn-sm"
                          disabled={selectedIds.size === 0}
                          onClick={() => void handleImportSelected()}
                        >
                          Importar ({selectedIds.size})
                        </button>
                      )}
                      {errorItems.length > 0 && (
                        <button
                          type="button"
                          className="btn btn-sec btn-sm"
                          onClick={() => void handleRetryErrors()}
                        >
                          Reintentar errores ({errorItems.length})
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-sec btn-sm"
                        disabled={loadingPdfs}
                        onClick={() =>
                          void loadPdfsInFolder(token, selectedFolder, {
                            remember: true,
                            allowAutoImport: true,
                          })
                        }
                      >
                        Sincronizar ahora
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Live progress bar placed at TOP so it's always visible on mobile/tablets */}
              {batchSummary && (
                <div className="drive-progress-inline">
                  <div className="drive-progress-head tabular-nums">
                    <span>
                      {batchRunning
                        ? `Procesando ${Math.min(batchSummary.done + 1, batchSummary.total)} / ${batchSummary.total}: ${batchSummary.currentName}`
                        : batchSummary.cancelled
                          ? 'Importación pausada'
                          : 'Importación finalizada'}
                    </span>
                    <strong>{overallPct}%</strong>
                  </div>
                  <div className="drive-progress-track">
                    <div
                      className="drive-progress-fill"
                      style={{width: `${batchRunning ? overallPct : 100}%`}}
                    />
                  </div>
                  <div className="drive-progress-detail tabular-nums">
                    {batchRunning && batchSummary.plateTotal > 0
                      ? `Extrayendo lámina ${batchSummary.plateDone} / ${batchSummary.plateTotal} · `
                      : ''}
                    Importados: <strong>{batchSummary.imported}</strong>
                    {batchSummary.failed > 0 ? (
                      <>
                        {' '}· Errores: <strong>{batchSummary.failed}</strong>
                      </>
                    ) : null}
                  </div>
                </div>
              )}

              {/* Compact error summary box placed at TOP so failed reasons are never hidden */}
              {errorItems.length > 0 && (
                <div className="drive-notice drive-error-summary" role="alert">
                  <strong>{errorItems.length} PDF(s) no se pudieron importar:</strong>
                  <ul className="drive-error-list">
                    {errorItems.map(({file, reason}) => (
                      <li key={file.id}>
                        <strong>{file.name}:</strong> {reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Quick filter & selection controls */}
              {pdfs.length > 0 && (
                <div className="drive-filter-bar">
                  <div className="drive-queue-tools">
                    <button
                      type="button"
                      className={`btn btn-sm ${queueFilter === 'all' ? 'btn-pri' : 'btn-sec'}`}
                      onClick={() => setQueueFilter('all')}
                    >
                      Ver todos ({pdfs.length})
                    </button>
                    <button
                      type="button"
                      className={`btn btn-sm ${queueFilter === 'pending' ? 'btn-pri' : 'btn-sec'}`}
                      onClick={() => setQueueFilter('pending')}
                    >
                      Pendientes ({pendingCount})
                    </button>
                    {errorItems.length > 0 && (
                      <button
                        type="button"
                        className={`btn btn-sm ${queueFilter === 'errors' ? 'btn-red' : 'btn-sec'}`}
                        onClick={() => setQueueFilter('errors')}
                      >
                        Con error ({errorItems.length})
                      </button>
                    )}
                  </div>
                  <div className="drive-queue-tools">
                    <button
                      type="button"
                      className="btn btn-sec btn-sm"
                      disabled={batchRunning}
                      onClick={selectPendingOnly}
                    >
                      Sel. pendientes
                    </button>
                    <button
                      type="button"
                      className="btn btn-sec btn-sm"
                      disabled={batchRunning}
                      onClick={selectAll}
                    >
                      Sel. todos
                    </button>
                    <button
                      type="button"
                      className="btn btn-sec btn-sm"
                      disabled={batchRunning}
                      onClick={selectNone}
                    >
                      Ninguno
                    </button>
                  </div>
                </div>
              )}

              {loadingPdfs ? (
                <div className="drive-folders-loading">
                  <div className="skeleton" style={{height: '38px', width: '100%'}} />
                  <div className="skeleton" style={{height: '38px', width: '100%'}} />
                  <div className="skeleton" style={{height: '38px', width: '100%'}} />
                </div>
              ) : pdfs.length === 0 ? (
                <p className="drive-empty-note">
                  No se encontraron archivos PDF dentro de esta carpeta ni en sus subcarpetas.
                </p>
              ) : (
                <div className="drive-table-wrap">
                  <table className="drive-table">
                    <thead>
                      <tr>
                        <th style={{width: '38px'}}>Sel.</th>
                        <th>Archivo PDF</th>
                        <th className="drive-col-hide-sm">Familia / Versión estimada</th>
                        <th className="col-right drive-col-hide-sm">Tamaño</th>
                        <th className="drive-col-hide-sm">Estado</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visiblePdfs.map((f) => {
                        const matched = findMatchingLoadedCatalog(f.name, index.catalogs);
                        const guessed = inferMetaFromFilename(f.name, '');
                        const st = rowStates[f.id];
                        const status: RowStatus = st?.status || (matched ? 'loaded' : 'pending');
                        const badgeClass =
                          status === 'imported' || status === 'loaded'
                            ? 'b-ok'
                            : status === 'error'
                              ? 'b-err'
                              : status === 'downloading' || status === 'extracting'
                                ? 'b-info'
                                : 'b-neutral';
                        const statusLabel =
                          st?.detail ||
                          (status === 'loaded'
                            ? `Ya cargado (${matched?.plateCount || 0} lám.)`
                            : 'Pendiente');

                        return (
                          <tr key={f.id}>
                            <td>
                              <input
                                type="checkbox"
                                checked={selectedIds.has(f.id)}
                                disabled={batchRunning}
                                onChange={() => toggleSelect(f.id)}
                                aria-label={`Seleccionar ${f.name}`}
                              />
                            </td>
                            <td className="drive-file-name">
                              <div className="drive-file-title">{f.name}</div>
                              {f.folderPath && (
                                <div className="drive-file-sub">{f.folderPath}</div>
                              )}
                              <div className="drive-row-mobile-status">
                                <span className={`badge ${badgeClass}`}>{statusLabel}</span>
                              </div>
                            </td>
                            <td className="drive-meta-cell drive-col-hide-sm">
                              {st?.catalogLabel ? (
                                <strong>{st.catalogLabel}</strong>
                              ) : (
                                <>
                                  <strong>{guessed.modelFamily}</strong>
                                  {guessed.version ? ` · ${guessed.version}` : ''}
                                  {guessed.revision ? ` (${guessed.revision})` : ''}
                                </>
                              )}
                            </td>
                            <td className="col-right mono tabular-nums drive-col-hide-sm">
                              {f.size ? formatBytes(f.size) : '—'}
                            </td>
                            <td className="drive-col-hide-sm">
                              <span className={`badge ${badgeClass}`}>{statusLabel}</span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Bottom secondary actions */}
              {pdfs.length > 0 && (
                <div className="drive-batch-bar">
                  <button
                    type="button"
                    className="btn btn-sec"
                    disabled={batchRunning}
                    onClick={() => localPdfInputRef.current?.click()}
                  >
                    Subir PDFs desde mi PC
                  </button>
                  <button
                    type="button"
                    className="btn btn-sec"
                    disabled={batchRunning || index.catalogs.length === 0}
                    onClick={onExportMasterIndex}
                  >
                    Exportar catalog_index.json
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Fallback progress box when importing local PDFs with no Drive folder open */}
      {batchSummary && !selectedFolder && (
        <div className="subcard drive-progress-box">
          <div className="drive-progress-head tabular-nums">
            <span>
              {batchRunning
                ? `Procesando ${Math.min(batchSummary.done + 1, batchSummary.total)} / ${batchSummary.total}: ${batchSummary.currentName}`
                : batchSummary.cancelled
                  ? 'Importación pausada'
                  : 'Importación finalizada'}
            </span>
            <strong>{overallPct}%</strong>
          </div>
          <div className="drive-progress-track">
            <div
              className="drive-progress-fill"
              style={{width: `${batchRunning ? overallPct : 100}%`}}
            />
          </div>
          <div className="drive-progress-detail tabular-nums">
            {batchRunning && batchSummary.plateTotal > 0
              ? `Extrayendo lámina ${batchSummary.plateDone} / ${batchSummary.plateTotal} · `
              : ''}
            Importados: <strong>{batchSummary.imported}</strong>
            {batchSummary.failed > 0 ? (
              <>
                {' '}· Errores: <strong>{batchSummary.failed}</strong>
              </>
            ) : null}
          </div>
        </div>
      )}

      <input
        ref={localPdfInputRef}
        type="file"
        accept=".pdf,application/pdf"
        multiple
        className="hidden"
        onChange={(e) => void handleLocalPdfFiles(e)}
      />
    </section>
  );
};
