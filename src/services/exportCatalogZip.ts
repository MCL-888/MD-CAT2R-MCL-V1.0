import type {MasterCatalogIndex} from '../types/catalog';
import {getDiagramBlobIfPresent, isSupportedImageBlob} from './catalogStore';
import {collectCatalogAssetPaths} from './offlineHelpers';
import {resolveCatalogAssetUrl, validateMasterIndex} from './searchLogic';
import {ZipArchiveWriter} from './zipExport';

export interface CatalogZipExportProgress {
  phase: 'json' | 'images' | 'finalizing';
  done: number;
  total: number;
  packedFiles: number;
  missingImages: number;
  bytesPacked: number;
}

export interface CatalogZipExportResult {
  filename: string;
  totalFiles: number;
  imagesIncluded: number;
  missingImages: number;
  zipBytes: number;
}

function buildReadmeText(index: MasterCatalogIndex, imagesIncluded: number, missingImages: number): string {
  const lines = [
    'MD CATÁLOGOS 2R · REFACCIONES MD',
    'Paquete de catálogos procesados listo para Cloudflare R2 / Cloudflare Pages',
    '========================================================================',
    '',
    `Catálogos incluidos: ${index.catalogs.length}`,
    `Láminas registradas: ${index.plates.length}`,
    `Piezas registradas:  ${index.parts.length}`,
    `Imágenes incluidas:  ${imagesIncluded}`,
    missingImages > 0 ? `Imágenes faltantes:  ${missingImages} (sin caché local o no disponibles al exportar)` : '',
    '',
    'Contenido:',
    '- catalog_index.json        -> Índice maestro combinado',
    '- <id_catalogo>.json        -> Archivo JSON individual por catálogo',
    '- covers/<id>.webp          -> Portadas de catálogo',
    '- plates/<id>/*.webp        -> Láminas técnicas HD',
    '',
    'Cómo publicar en Cloudflare R2 o Pages:',
    '1. Descomprime este ZIP.',
    '2. Sube todo el contenido (sin crear una carpeta padre extra) a la raíz del bucket R2',
    '   o dentro de /catalog-data/ en Cloudflare Pages.',
    '3. Si usas dominio propio o URL pública r2.dev, habilita acceso público de lectura y CORS GET.',
    '4. En la app abre Ajustes -> URL base de catálogos y pega esa URL (terminando en "/").',
    '   También puedes definir VITE_CATALOG_BASE_URL en el proyecto para que sea la URL predeterminada.',
    '5. Pulsa "Actualizar desde URL". Todos los equipos cargarán el índice y podrán descargar',
    '   todo para uso offline con un solo toque.',
    '',
  ].filter(Boolean);
  return lines.join('\n');
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * Exports the entire active catalog library (master index, per-catalog JSON files,
 * covers, and plates WebP/JPEG from IndexedDB or remote base URL) into a single
 * Cloudflare R2 / Pages-ready ZIP archive.
 */
export async function exportCatalogPackageZip(
  rawIndex: MasterCatalogIndex,
  catalogBaseUrl: string,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: CatalogZipExportProgress) => void;
  } = {},
): Promise<CatalogZipExportResult> {
  const {signal, onProgress} = options;
  const index = validateMasterIndex(rawIndex);
  const writer = new ZipArchiveWriter();

  const assetPaths = collectCatalogAssetPaths(index);
  const totalWork = 1 + index.catalogs.length + assetPaths.length;
  let done = 0;
  let imagesIncluded = 0;
  let missingImages = 0;
  let lastEmitTs = 0;

  const emit = (phase: CatalogZipExportProgress['phase'], force = false) => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (!force && now - lastEmitTs < 100 && done < totalWork) return;
    lastEmitTs = now;
    onProgress?.({
      phase,
      done,
      total: totalWork,
      packedFiles: writer.entryCount,
      missingImages,
      bytesPacked: writer.bytesWritten,
    });
  };

  emit('json', true);

  // 1. Combined master index
  writer.addText('catalog_index.json', JSON.stringify(index));
  done += 1;

  // 2. Individual JSON per catalog (matching public/catalog-data/<id>.json layout)
  for (const cat of index.catalogs) {
    if (signal?.aborted) {
      throw new DOMException('Exportación cancelada por el usuario.', 'AbortError');
    }
    const singleBundle: MasterCatalogIndex = {
      schemaVersion: 1,
      generatedAt: index.generatedAt,
      catalogs: [cat],
      plates: index.plates.filter((p) => p.catalogId === cat.id),
      parts: index.parts.filter((p) => p.catalogId === cat.id),
      replacements: index.replacements.filter((r) => r.catalogId === cat.id),
      kits: index.kits.filter((k) => k.catalogId === cat.id),
    };
    writer.addText(`${cat.id}.json`, JSON.stringify(singleBundle));
    done += 1;
  }
  emit('images', true);

  // 3. Covers and plate WebP blobs (IndexedDB first, remote fetch fallback)
  for (const relPath of assetPaths) {
    if (signal?.aborted) {
      throw new DOMException('Exportación cancelada por el usuario.', 'AbortError');
    }
    let blob = await getDiagramBlobIfPresent(catalogBaseUrl, relPath);
    if (!blob) {
      try {
        const url = resolveCatalogAssetUrl(catalogBaseUrl, relPath);
        const res = await fetch(url, {signal});
        if (res.ok && !(res.headers.get('content-type') || '').toLowerCase().includes('text/html')) {
          const fetched = await res.blob();
          if (await isSupportedImageBlob(fetched)) blob = fetched;
        }
      } catch (err: any) {
        if (signal?.aborted || err?.name === 'AbortError') {
          throw new DOMException('Exportación cancelada por el usuario.', 'AbortError');
        }
      }
    }

    if (blob && blob.size > 0) {
      const added = await writer.addBlob(relPath, blob);
      if (added) imagesIncluded += 1;
    } else {
      missingImages += 1;
    }
    done += 1;
    emit('images', false);
  }

  emit('finalizing', true);
  writer.addText('README_SUBIR_CLOUDFLARE.txt', buildReadmeText(index, imagesIncluded, missingImages));

  const zipBlob = writer.finalize();
  const dateStamp = new Date().toISOString().slice(0, 10);
  const filename = `md_catalogos_2r_cloudflare_${dateStamp}.zip`;
  triggerBlobDownload(zipBlob, filename);

  return {
    filename,
    totalFiles: writer.entryCount,
    imagesIncluded,
    missingImages,
    zipBytes: zipBlob.size,
  };
}
