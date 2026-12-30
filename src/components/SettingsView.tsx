import React, {useRef, useState} from 'react';
import type {AppSettings, DiagramCacheStats, MasterCatalogIndex, OfflineDownloadState} from '../types/catalog';
import {hashPin, sanitizeBaseUrl, sanitizeSuiteUrl} from '../services/appSettings';
import {computeOfflinePercent} from '../services/offlineHelpers';
import {DriveImportPanel} from './DriveImportPanel';
import {exportCatalogPackageZip, type CatalogZipExportProgress} from '../services/exportCatalogZip';
import {formatBytes} from '../services/searchLogic';

interface SettingsViewProps {
  index: MasterCatalogIndex;
  settings: AppSettings;
  cacheStats: DiagramCacheStats;
  offlineTotal: number;
  offlineCachedCount: number;
  offlineDownload: OfflineDownloadState;
  onDownloadAllOffline: () => void;
  onCancelOfflineDownload: () => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onReloadFromUrl: (url: string) => Promise<void>;
  onImportJsonFile: (file: File) => Promise<void>;
  onMergeJsonFile: (file: File) => Promise<void>;
  onImportExtractedBundle: (bundle: MasterCatalogIndex, assets: Map<string, Blob>) => Promise<void>;
  onExportMasterIndex: () => void;
  onClearDiagramCache: () => Promise<void>;
  onResetAllCatalogs: () => Promise<void>;
  onLockNow: () => void;
  notify: (msg: string) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  index,
  settings,
  cacheStats,
  offlineTotal,
  offlineCachedCount,
  offlineDownload,
  onDownloadAllOffline,
  onCancelOfflineDownload,
  onUpdateSettings,
  onReloadFromUrl,
  onImportJsonFile,
  onMergeJsonFile,
  onImportExtractedBundle,
  onExportMasterIndex,
  onClearDiagramCache,
  onResetAllCatalogs,
  onLockNow,
  notify,
}) => {
  const [baseUrlInput, setBaseUrlInput] = useState(settings.catalogBaseUrl);
  const [suiteUrlInput, setSuiteUrlInput] = useState(settings.mdSuiteUrl);
  const [lruMbInput, setLruMbInput] = useState(String(settings.lruMaxMb));
  const [loadingUrl, setLoadingUrl] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [resettingAll, setResettingAll] = useState(false);
  const [zipExporting, setZipExporting] = useState(false);
  const [zipProgress, setZipProgress] = useState<CatalogZipExportProgress | null>(null);
  const zipAbortRef = useRef<AbortController | null>(null);
  const [newPin, setNewPin] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);
  const mergeFileRef = useRef<HTMLInputElement | null>(null);

  const cachePct =
    cacheStats.maxBytes > 0
      ? Math.min(100, Math.round((cacheStats.bytes / cacheStats.maxBytes) * 100))
      : 0;

  const handleSaveAndReload = async () => {
    const raw = baseUrlInput.trim();
    const clean = sanitizeBaseUrl(raw || './catalog-data/');
    if (raw && clean !== raw) {
      notify('URL inválida: usa https://, http:// o una ruta relativa (./catalog-data/).');
      setBaseUrlInput(clean);
      return;
    }
    setBaseUrlInput(clean);
    onUpdateSettings({catalogBaseUrl: clean});
    setLoadingUrl(true);
    try {
      await onReloadFromUrl(clean);
    } finally {
      setLoadingUrl(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await onImportJsonFile(file);
    } finally {
      e.target.value = '';
    }
  };

  const handleMergeFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await onMergeJsonFile(file);
    } finally {
      e.target.value = '';
    }
  };

  const handleClearCache = async () => {
    setClearingCache(true);
    try {
      await onClearDiagramCache();
    } finally {
      setClearingCache(false);
    }
  };

  const handleConfirmResetAll = async () => {
    setResettingAll(true);
    try {
      await onResetAllCatalogs();
      setConfirmingReset(false);
    } finally {
      setResettingAll(false);
    }
  };

  const handleExportZip = async () => {
    if (zipExporting || index.catalogs.length === 0) return;
    const controller = new AbortController();
    zipAbortRef.current = controller;
    setZipExporting(true);
    setZipProgress({
      phase: 'json',
      done: 0,
      total: 1 + index.catalogs.length,
      packedFiles: 0,
      missingImages: 0,
      bytesPacked: 0,
    });
    try {
      const res = await exportCatalogPackageZip(index, settings.catalogBaseUrl, {
        signal: controller.signal,
        onProgress: (p) => setZipProgress(p),
      });
      const missMsg =
        res.missingImages > 0 ? ` (${res.missingImages} imagen/es faltantes)` : '';
      notify(
        `ZIP listo: ${res.filename} · ${res.imagesIncluded} imágenes · ${formatBytes(res.zipBytes)}${missMsg}`,
      );
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        notify('Exportación ZIP cancelada.');
      } else {
        notify(`Error al generar ZIP: ${err?.message || 'desconocido'}`);
      }
    } finally {
      zipAbortRef.current = null;
      setZipExporting(false);
      setZipProgress(null);
    }
  };

  const handleCancelZip = () => {
    zipAbortRef.current?.abort();
  };

  const handleSaveSuiteUrl = () => {
    const raw = suiteUrlInput.trim();
    const clean = sanitizeSuiteUrl(raw);
    if (raw && !clean) {
      notify('URL de MD Suite inválida: usa https:// o http://.');
      return;
    }
    setSuiteUrlInput(clean);
    onUpdateSettings({mdSuiteUrl: clean});
    notify(clean ? 'URL de retorno a MD Suite guardada' : 'Enlace a MD Suite limpiado');
  };

  const handleSaveLru = () => {
    const n = Math.max(10, Math.min(1000, parseInt(lruMbInput, 10) || 120));
    setLruMbInput(String(n));
    onUpdateSettings({lruMaxMb: n});
    notify(`Límite de caché LRU ajustado a ${n} MB`);
  };

  const handleEnablePin = async () => {
    const clean = newPin.replace(/\D/g, '');
    if (clean.length < 4 || clean.length > 8) {
      notify('El PIN debe tener entre 4 y 8 dígitos.');
      return;
    }
    const pinHash = await hashPin(clean);
    onUpdateSettings({pinEnabled: true, pinHash});
    setNewPin('');
    notify('PIN de acceso activado.');
  };

  const handleDisablePin = () => {
    onUpdateSettings({pinEnabled: false, pinHash: ''});
    notify('PIN desactivado.');
  };

  return (
    <div className="page-container">
      <div style={{marginBottom: '14px'}}>
        <DriveImportPanel
          index={index}
          catalogBaseUrl={settings.catalogBaseUrl}
          onImportExtractedBundle={onImportExtractedBundle}
          onExportMasterIndex={onExportMasterIndex}
          notify={notify}
        />
      </div>
      <div className="split-50">
        {/* Fuente de índice */}
        <section className="card">
          <div className="sec-head">
            <h1 className="sec-title">Índice de Catálogos (IndexedDB)</h1>
            <span className={`badge ${index.catalogs.length > 0 ? 'b-ok' : 'b-neutral'} tabular-nums`}>
              {index.catalogs.length} {index.catalogs.length === 1 ? 'cargado' : 'cargados'}
            </span>
          </div>
          <p style={{fontSize: '12.5px', color: 'var(--muted)', margin: '0 0 10px 0'}}>
            Los datos se guardan en IndexedDB (nunca en <span className="mono">localStorage</span>). Compatible con Cloudflare Pages hoy y Cloudflare R2 mañana.
          </p>

          <div className="subcard tabular-nums" style={{fontSize: '12.5px'}}>
            <div><strong>Láminas:</strong> {index.plates.length} · <strong>Piezas:</strong> {index.parts.length.toLocaleString('es-MX')}</div>
            <div><strong>Reemplazos:</strong> {index.replacements.length} · <strong>Kits:</strong> {index.kits.length}</div>
            <div style={{color: 'var(--muted)', marginTop: '2px'}}>
              Actualizado: {new Date(index.generatedAt).toLocaleString('es-MX')}
            </div>
          </div>

          <label htmlFor="baseUrlInput" className="field-lbl">
            URL base de catálogos (VITE_CATALOG_BASE_URL)
          </label>
          <input
            id="baseUrlInput"
            type="text"
            className="inp mono"
            style={{fontSize: '12.5px', marginBottom: '8px'}}
            value={baseUrlInput}
            onChange={(e) => setBaseUrlInput(e.target.value)}
            placeholder="./catalog-data/"
          />

          <div className="grid-2" style={{marginBottom: '8px'}}>
            <button
              type="button"
              className="btn btn-pri btn-sm"
              disabled={loadingUrl}
              onClick={() => void handleSaveAndReload()}
            >
              {loadingUrl ? 'Actualizando…' : 'Actualizar desde URL'}
            </button>
            <button
              type="button"
              className="btn btn-sec btn-sm"
              onClick={() => mergeFileRef.current?.click()}
            >
              Agregar / fusionar JSON
            </button>
          </div>
          <button
            type="button"
            className="btn btn-sec btn-sm"
            style={{width: '100%', marginBottom: '10px'}}
            onClick={() => fileRef.current?.click()}
          >
            Reemplazar índice completo (.json)
          </button>

          <div className="subcard" style={{marginBottom: 0}}>
            <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '4px'}}>
              <strong style={{fontSize: '12.5px'}}>Paquete para Cloudflare R2 / Pages</strong>
              <span className="badge b-info tabular-nums">{index.catalogs.length} {index.catalogs.length === 1 ? 'catálogo' : 'catálogos'}</span>
            </div>
            <p style={{fontSize: '12px', color: 'var(--muted)', margin: '0 0 8px 0'}}>
              Empaqueta <span className="mono">catalog_index.json</span>, cada JSON individual, portadas y láminas WebP guardadas en un solo archivo ZIP listo para subir.
            </p>
            {zipExporting && zipProgress && (() => {
              const pct = zipProgress.total > 0 ? Math.min(100, Math.round((zipProgress.done / zipProgress.total) * 100)) : 0;
              return (
                <div style={{marginBottom: '8px'}}>
                  <div style={{height: '8px', background: 'var(--border)', borderRadius: '999px', overflow: 'hidden', marginBottom: '4px'}}>
                    <div
                      style={{
                        width: `${pct}%`,
                        height: '100%',
                        background: 'var(--primary)',
                        borderRadius: '999px',
                        transition: 'width 150ms ease',
                      }}
                    />
                  </div>
                  <div className="tabular-nums" style={{fontSize: '11.5px', color: 'var(--muted)'}}>
                    {zipProgress.phase === 'finalizing'
                      ? 'Cerrando archivo ZIP…'
                      : `Empaquetando ${zipProgress.done} / ${zipProgress.total} (${pct}%) · ${formatBytes(zipProgress.bytesPacked)}`}
                    {zipProgress.missingImages > 0 ? ` · ${zipProgress.missingImages} sin imagen` : ''}
                  </div>
                </div>
              );
            })()}
            {zipExporting ? (
              <button
                type="button"
                className="btn btn-sec btn-sm"
                style={{width: '100%'}}
                onClick={handleCancelZip}
              >
                Cancelar exportación ZIP
              </button>
            ) : (
              <div className="grid-2">
                <button
                  type="button"
                  className="btn btn-pri btn-sm"
                  disabled={index.catalogs.length === 0}
                  onClick={() => void handleExportZip()}
                >
                  Exportar paquete ZIP
                </button>
                <button
                  type="button"
                  className="btn btn-sec btn-sm"
                  disabled={index.catalogs.length === 0}
                  onClick={onExportMasterIndex}
                >
                  Solo JSON
                </button>
              </div>
            )}
          </div>
          <input
            ref={mergeFileRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => void handleMergeFileChange(e)}
          />
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => void handleFileChange(e)}
          />
        </section>

        {/* Caché LRU de Diagramas WebP */}
        <section className="card cyan">
          <div className="sec-head">
            <h2 className="sec-title">Caché de diagramas WebP (LRU)</h2>
            <span className="badge b-cyan tabular-nums">
              {cacheStats.count} archivos
            </span>
          </div>
          <p style={{fontSize: '12.5px', color: 'var(--muted)', margin: '0 0 10px 0'}}>
            Las láminas WebP HD se descargan bajo demanda y se guardan localmente hasta el límite LRU. Limpiar esta caché <strong>no borra</strong> el índice de piezas.
          </p>

          <div className="subcard">
            <div style={{display: 'flex', justifyContent: 'space-between', fontSize: '12.5px', fontWeight: 700, marginBottom: '6px'}} className="tabular-nums">
              <span>Espacio usado: {formatBytes(cacheStats.bytes)}</span>
              <span style={{color: 'var(--muted)'}}>Límite: {settings.lruMaxMb} MB</span>
            </div>
            <div style={{height: '8px', background: 'var(--border)', borderRadius: '999px', overflow: 'hidden'}}>
              <div
                style={{
                  width: `${cachePct}%`,
                  height: '100%',
                  background: 'var(--cyan)',
                  borderRadius: '999px',
                  transition: 'width 200ms ease',
                }}
              />
            </div>
          </div>

          <div style={{display: 'flex', gap: '8px', alignItems: 'flex-end', marginBottom: '10px'}}>
            <div style={{flex: 1}}>
              <label htmlFor="lruLimitInput" className="field-lbl">Límite LRU (MB)</label>
              <input
                id="lruLimitInput"
                type="number"
                min={10}
                max={1000}
                className="inp tabular-nums"
                value={lruMbInput}
                onChange={(e) => setLruMbInput(e.target.value)}
              />
            </div>
            <button type="button" className="btn btn-sec" onClick={handleSaveLru}>
              Guardar
            </button>
          </div>

          <div className="subcard" style={{marginBottom: '10px'}}>
            <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', fontSize: '12.5px', fontWeight: 700, marginBottom: '6px'}} className="tabular-nums">
              <span>Modo offline completo: {offlineCachedCount} / {offlineTotal}</span>
              <span className={`badge ${offlineTotal > 0 && offlineCachedCount >= offlineTotal ? 'b-ok' : 'b-neutral'}`}>
                {offlineTotal > 0 && offlineCachedCount >= offlineTotal
                  ? 'Todo listo offline'
                  : offlineDownload.running
                    ? `${computeOfflinePercent(offlineDownload.done, offlineDownload.total)}%`
                    : `${Math.max(0, offlineTotal - offlineCachedCount)} pendientes`}
              </span>
            </div>
            {offlineDownload.running && (
              <div style={{marginBottom: '8px'}}>
                <div style={{height: '8px', background: 'var(--border)', borderRadius: '999px', overflow: 'hidden', marginBottom: '4px'}}>
                  <div
                    style={{
                      width: `${computeOfflinePercent(offlineDownload.done, offlineDownload.total)}%`,
                      height: '100%',
                      background: 'var(--green)',
                      borderRadius: '999px',
                      transition: 'width 150ms ease',
                    }}
                  />
                </div>
                <div className="tabular-nums" style={{fontSize: '11.5px', color: 'var(--muted)'}}>
                  Descargando {offlineDownload.done} / {offlineDownload.total}
                  {offlineDownload.bytesDownloaded > 0 ? ` · ${formatBytes(offlineDownload.bytesDownloaded)} bajados` : ''}
                  {offlineDownload.failed > 0 ? ` · ${offlineDownload.failed} errores` : ''}
                </div>
              </div>
            )}
            {offlineDownload.running ? (
              <button
                type="button"
                className="btn btn-sec btn-sm"
                style={{width: '100%'}}
                onClick={onCancelOfflineDownload}
              >
                Cancelar descarga
              </button>
            ) : (
              <button
                type="button"
                className={`btn ${offlineTotal > 0 && offlineCachedCount >= offlineTotal ? 'btn-sec' : 'btn-green'} btn-sm`}
                style={{width: '100%'}}
                disabled={offlineTotal === 0 || offlineCachedCount >= offlineTotal}
                onClick={onDownloadAllOffline}
              >
                {offlineTotal > 0 && offlineCachedCount >= offlineTotal
                  ? 'Todos los catálogos guardados offline'
                  : offlineCachedCount > 0
                    ? `Descargar faltantes para modo offline (${offlineTotal - offlineCachedCount})`
                    : `Descargar todo para modo offline (${offlineTotal} imágenes)`}
              </button>
            )}
          </div>

          <button
            type="button"
            className="btn btn-sec"
            style={{width: '100%', marginBottom: '8px'}}
            disabled={clearingCache || cacheStats.count === 0}
            onClick={() => void handleClearCache()}
          >
            {clearingCache ? 'Limpiando caché…' : 'Limpiar solo caché de diagramas'}
          </button>

          {confirmingReset ? (
            <div className="subcard" style={{marginBottom: 0, borderColor: 'var(--red)', background: 'var(--red-bg)'}}>
              <p style={{fontSize: '12.5px', fontWeight: 700, color: 'var(--red-text)', margin: '0 0 8px 0'}}>
                Se borrarán todos los catálogos, láminas guardadas y marcadores para empezar de cero. ¿Confirmar?
              </p>
              <div className="grid-2">
                <button
                  type="button"
                  className="btn btn-red btn-sm"
                  disabled={resettingAll}
                  onClick={() => void handleConfirmResetAll()}
                >
                  {resettingAll ? 'Borrando…' : 'Sí, borrar todo'}
                </button>
                <button
                  type="button"
                  className="btn btn-sec btn-sm"
                  disabled={resettingAll}
                  onClick={() => setConfirmingReset(false)}
                >
                  Cancelar
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="btn btn-red"
              style={{width: '100%'}}
              disabled={resettingAll || (index.catalogs.length === 0 && cacheStats.count === 0)}
              onClick={() => setConfirmingReset(true)}
            >
              Borrar todos los catálogos y empezar de cero
            </button>
          )}
        </section>

        {/* Integración MD Suite & Apariencia */}
        <section className="card green">
          <div className="sec-head">
            <h2 className="sec-title">Enlace con MD Suite y Tema</h2>
          </div>

          <label htmlFor="suiteUrlInput" className="field-lbl">
            URL para regresar a MD Suite
          </label>
          <div style={{display: 'flex', gap: '8px', marginBottom: '12px'}}>
            <input
              id="suiteUrlInput"
              type="url"
              className="inp"
              value={suiteUrlInput}
              onChange={(e) => setSuiteUrlInput(e.target.value)}
              placeholder="https://mdsuite.tu-dominio.com"
            />
            <button type="button" className="btn btn-sec" onClick={handleSaveSuiteUrl}>
              Guardar
            </button>
          </div>

          <div className="seg-tabs" role="group" aria-label="Tema visual">
            <button
              type="button"
              className={`seg-tab${settings.theme === 'light' ? ' active' : ''}`}
              onClick={() => onUpdateSettings({theme: 'light'})}
            >
              Modo claro
            </button>
            <button
              type="button"
              className={`seg-tab${settings.theme === 'dark' ? ' active' : ''}`}
              onClick={() => onUpdateSettings({theme: 'dark'})}
            >
              Modo oscuro
            </button>
          </div>
        </section>

        {/* Acceso por PIN opcional */}
        <section className="card amber">
          <div className="sec-head">
            <h2 className="sec-title">Acceso por PIN (Opcional)</h2>
            <span className={`badge ${settings.pinEnabled ? 'b-ok' : 'b-neutral'}`}>
              {settings.pinEnabled ? 'Activo' : 'Desactivado'}
            </span>
          </div>
          <p style={{fontSize: '12.5px', color: 'var(--muted)', margin: '0 0 10px 0'}}>
            Protege el acceso en dispositivos compartidos con un PIN local cifrado (PBKDF2-SHA256 con sal aleatoria).
          </p>

          <label htmlFor="newPinInput" className="field-lbl">
            {settings.pinEnabled ? 'Cambiar PIN (4 a 8 dígitos)' : 'Definir nuevo PIN (4 a 8 dígitos)'}
          </label>
          <div style={{display: 'flex', gap: '8px', marginBottom: '10px'}}>
            <input
              id="newPinInput"
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              maxLength={8}
              className="inp mono"
              placeholder="••••"
              value={newPin}
              onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ''))}
            />
            <button type="button" className="btn btn-pri" onClick={() => void handleEnablePin()}>
              Activar
            </button>
          </div>

          {settings.pinEnabled && (
            <div className="grid-2">
              <button type="button" className="btn btn-sec btn-sm" onClick={onLockNow}>
                Bloquear ahora
              </button>
              <button type="button" className="btn btn-sec btn-sm" onClick={handleDisablePin}>
                Desactivar PIN
              </button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
