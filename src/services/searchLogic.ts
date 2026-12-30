import type {
  CatalogMeta,
  FuelFilter,
  KitDefinition,
  MasterCatalogIndex,
  PartEntry,
  PartOccurrence,
  PartQty,
  PartReplacement,
  PartSearchGroup,
  PlateInfo,
  Segment,
  SegmentFilter,
} from '../types/catalog';

export function normalizePartCode(raw: string): string {
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

export function stripLeadingZeros(code: string): string {
  const norm = normalizePartCode(code);
  return norm.replace(/^0+(?=[A-Z0-9])/, '');
}

export function normalizeText(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function isQtyActive(val?: string): boolean {
  const s = String(val || '').trim();
  return s !== '' && s !== '-' && s !== '--' && s !== '–' && s !== '—';
}

export function getPrimaryQty(qty?: PartQty): string {
  if (!qty) return '—';
  if (isQtyActive(qty.std)) return String(qty.std).trim();
  if (isQtyActive(qty.pet)) return String(qty.pet).trim();
  if (isQtyActive(qty.cng)) return String(qty.cng).trim();
  if (isQtyActive(qty.lpg)) return String(qty.lpg).trim();
  return '—';
}

export function createEmptyMasterIndex(): MasterCatalogIndex {
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    catalogs: [],
    plates: [],
    parts: [],
    replacements: [],
    kits: [],
  };
}

export function resolveCatalogBaseUrl(configured?: string): string {
  const raw = String(configured || '').trim() || './catalog-data/';
  if (/^(javascript|vbscript|data):/i.test(raw) || raw.startsWith('//')) {
    return './catalog-data/';
  }
  return raw.endsWith('/') ? raw : `${raw}/`;
}

export function resolveCatalogAssetUrl(baseUrl: string, relativePath: string): string {
  const rawRel = String(relativePath || '').trim();
  if (!rawRel) return resolveCatalogBaseUrl(baseUrl);
  if (/^(javascript|vbscript):/i.test(rawRel) || /^data:(?!image\/(?:webp|png|jpeg|gif);)/i.test(rawRel)) {
    return resolveCatalogBaseUrl(baseUrl);
  }
  if (/^https?:\/\//i.test(rawRel) || rawRel.startsWith('blob:') || /^data:image\/(?:webp|png|jpeg|gif);/i.test(rawRel)) {
    return rawRel;
  }
  const safeRel = rawRel
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .join('/');
  return `${resolveCatalogBaseUrl(baseUrl)}${safeRel}`;
}

export function resolveIndexUrl(baseUrl: string): string {
  const clean = String(baseUrl || '').trim() || './catalog-data/';
  if (/^(javascript|vbscript|data):/i.test(clean) || clean.startsWith('//')) {
    return './catalog-data/catalog_index.json';
  }
  if (/\.json(\?.*)?$/i.test(clean)) {
    return clean;
  }
  return `${resolveCatalogBaseUrl(clean)}catalog_index.json`;
}

/**
 * Removes ASCII control chars, zero-width marks, and collapses whitespace so
 * PDF font-encoding glitches never render as invisible/blank titles or "· ·".
 */
export function cleanPrintableText(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function humanizeCatalogId(catalogId: string): string {
  const cleaned = cleanPrintableText(catalogId)
    .replace(/^_+/, '')
    .replace(/[_-]+(20\d{2})[_-](\d{2})$/, '')
    .replace(/[_-]+(20\d{2})$/, '')
    .replace(/[_-]+/g, ' ')
    .trim();
  if (!/[a-zA-Z0-9áéíóúÁÉÍÓÚñÑ]{2,}/.test(cleaned)) return '';
  return cleaned.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

export function inferCatalogDisplayName(
  catalog: Pick<CatalogMeta, 'id' | 'name' | 'modelFamily' | 'version' | 'revision' | 'year'>,
): string {
  const rawName = cleanPrintableText(catalog.name);
  // Strip parenthesized trailing revision/year just to test if the real title has readable chars
  const baseCheck = rawName.replace(/\(20\d{2}(?:[-_ ]\d{2})?\)/g, '').trim();
  if (/[a-zA-Z0-9áéíóúÁÉÍÓÚñÑ]{2,}/.test(baseCheck)) {
    return rawName;
  }
  const rev = cleanPrintableText(catalog.revision || catalog.year);
  const fam = cleanPrintableText(catalog.modelFamily);
  const ver = cleanPrintableText(catalog.version);
  const composed = [fam, ver].filter((s) => /[a-zA-Z0-9]/.test(s)).join(' ').trim();
  const base = composed || humanizeCatalogId(catalog.id) || 'Catálogo 2R';
  return rev && !base.includes(rev) ? `${base} (${rev})` : base;
}

const KNOWN_2R_FAMILIES: Array<{pattern: RegExp; family: string}> = [
  {pattern: /\bdominar\b/i, family: 'Dominar'},
  {pattern: /\bavenger\b/i, family: 'Avenger'},
  {pattern: /\bpulsar\b/i, family: 'Pulsar'},
  {pattern: /\bdiscover\b/i, family: 'Discover'},
  {pattern: /\bplatina\b/i, family: 'Platina'},
  {pattern: /\bboxer\b/i, family: 'Boxer'},
  {pattern: /\brouser\b/i, family: 'Rouser'},
  {pattern: /\bfreedom\b/i, family: 'Freedom'},
  {pattern: /\bcheetah\b/i, family: 'Cheetah'},
  {pattern: /\bchetak\b/i, family: 'Chetak'},
  {pattern: /\bct\s*[-]?\s*(?:100|110|125)\b/i, family: 'CT'},
  {pattern: /\bct\b/i, family: 'CT'},
  {pattern: /\bv\s*[-]?\s*(?:12|15)\b/i, family: 'V'},
  {pattern: /\bcruise\b/i, family: 'Avenger'},
  {pattern: /\b(?:ns|rs|as)\s*[-]?\s*(?:125|150|160|200|400)\b/i, family: 'Pulsar'},
  {pattern: /\bbm\s*[-]?\s*(?:100|125|150)\b/i, family: 'Boxer'},
];

const BOILERPLATE_PREFIX_RE =
  /^(?:(?:spare\s+parts?\s+catalog(?:ue)?|parts?\s+catalog(?:ue)?|parts?\s+list|cat[aá]logo(?:\s+de\s+(?:partes|refacciones|piezas))?|manual(?:\s+de\s+(?:partes|refacciones))?|lista\s+de\s+(?:partes|refacciones)|refacciones(?:\s+md|\s+2r)?|md\s+suite(?:\s+mcl)?|bajaj(?:\s+auto(?:\s+ltd\.?)?)?|motorcycle|motocicleta|moto|edici[oó]n|edition|rev(?:isi[oó]n|\.)?|versi[oó]n|modelo|model|doc(?:umento|\.)?(?:\s+no\.?)?|2r|es|en|de|del|para)\b[\s:._\-–—·/]*)+/i;

const BOILERPLATE_SUFFIX_RE =
  /(?:[\s:._\-–—·/]*(?:\b(?:spare\s+parts?\s+catalog(?:ue)?|parts?\s+catalog(?:ue)?|parts?\s+list|cat[aá]logo(?:\s+de\s+(?:partes|refacciones|piezas))?|refacciones(?:\s+md|\s+2r)?|md\s+suite(?:\s+mcl)?|bajaj(?:\s+auto(?:\s+ltd\.?)?)?|es|en|rev(?:isi[oó]n|\.)?)\b))+$/i;

const BOILERPLATE_ONLY_WORDS = new Set([
  'bajaj',
  'auto',
  'ltd',
  'catalogo',
  'catálogo',
  'spare',
  'parts',
  'part',
  'catalogue',
  'catalog',
  'list',
  'lista',
  'partes',
  'refacciones',
  'piezas',
  'manual',
  'md',
  'suite',
  'mcl',
  '2r',
  'es',
  'en',
  'moto',
  'motorcycle',
  'motocicleta',
  'edicion',
  'edición',
  'edition',
  'revision',
  'revisión',
  'rev',
  'index',
  'indice',
  'índice',
  'contents',
  'fecha',
  'date',
  'modelo',
  'model',
  'doc',
  'documento',
  'pagina',
  'página',
  'page',
  'lamina',
  'lámina',
  'copyright',
  'confidential',
  'de',
  'del',
  'para',
]);

export function detectKnown2RFamily(raw: string): string {
  const cleaned = cleanPrintableText(raw);
  if (!cleaned) return '';
  for (const entry of KNOWN_2R_FAMILIES) {
    if (entry.pattern.test(cleaned)) return entry.family;
  }
  return '';
}

export function stripCatalogBoilerplate(raw: string): string {
  let text = cleanPrintableText(raw);
  if (!text) return '';
  let prev = '';
  while (text && text !== prev) {
    prev = text;
    text = text.replace(BOILERPLATE_PREFIX_RE, '').replace(BOILERPLATE_SUFFIX_RE, '').trim();
  }
  return text.replace(/^[\s:._\-–—·/]+|[\s:._\-–—·/]+$/g, '').trim();
}

export interface MotorcycleDescriptor {
  display: string;
  modelFamily: string;
  version: string;
  knownFamily: boolean;
  variantScore: number;
}

export function countMotorcycleVariantTokens(raw: string): number {
  const cleaned = cleanPrintableText(raw);
  if (!cleaned) return 0;
  let score = 0;
  if (/\b(?:100|110|125|135|150|160|180|200|220|250|400)(?:\s*cc)?\b/i.test(cleaned)) {
    score += 3;
  }
  const variants = cleaned.match(
    /\b(?:ns|rs|as|ug\s*\d*|bm|bs\s*(?:iii|iv|vi|3|4|6)|dts-?i|efi|fi|abs|ks|es|st|dls|street|cruise|neon|twin|spark|pro|max|plus|dx|dt|s|r|f|n|v\d+)\b/gi,
  );
  if (variants) score += Math.min(6, variants.length * 2);
  return score;
}

export function extractMotorcycleDescriptor(raw: string): MotorcycleDescriptor {
  const stripped = stripCatalogBoilerplate(raw);
  const base = stripped || cleanPrintableText(raw);
  const known = detectKnown2RFamily(base) || detectKnown2RFamily(raw);
  const words = base.split(/\s+/).filter(Boolean);

  let modelFamily = known;
  let version = '';

  if (known) {
    const famIdx = words.findIndex((w) => normalizeText(w) === normalizeText(known));
    if (famIdx >= 0) {
      const displaySlice = words.slice(famIdx).join(' ').trim();
      version = words.slice(famIdx + 1).join(' ').trim();
      return {
        display: displaySlice || base,
        modelFamily: known,
        version,
        knownFamily: true,
        variantScore: countMotorcycleVariantTokens(displaySlice || base),
      };
    }
    return {
      display: base,
      modelFamily: known,
      version: words.join(' ').trim(),
      knownFamily: true,
      variantScore: countMotorcycleVariantTokens(base),
    };
  }

  const meaningfulIdx = words.findIndex((w) => {
    const nw = normalizeText(w).replace(/[^a-z0-9]/g, '');
    return nw.length >= 2 && !BOILERPLATE_ONLY_WORDS.has(nw) && !/^20\d{2}$/.test(nw);
  });
  if (meaningfulIdx >= 0) {
    const chosen = words[meaningfulIdx];
    modelFamily = chosen.charAt(0).toUpperCase() + chosen.slice(1);
    version = words.slice(meaningfulIdx + 1).join(' ').trim();
    const display = words.slice(meaningfulIdx).join(' ').trim();
    return {
      display,
      modelFamily,
      version,
      knownFamily: false,
      variantScore: countMotorcycleVariantTokens(display),
    };
  }

  return {
    display: base,
    modelFamily: 'Otros',
    version: '',
    knownFamily: false,
    variantScore: 0,
  };
}

export function inferModelFamily(catalog: Pick<CatalogMeta, 'modelFamily' | 'name' | 'id'>): string {
  const explicit = cleanPrintableText(catalog.modelFamily);
  const explicitNorm = normalizeText(explicit).replace(/[^a-z0-9]/g, '');
  if (
    explicit &&
    /[a-zA-Z0-9áéíóúÁÉÍÓÚñÑ]{2,}/.test(explicit) &&
    !BOILERPLATE_ONLY_WORDS.has(explicitNorm)
  ) {
    const knownExplicit = detectKnown2RFamily(explicit);
    return knownExplicit || explicit;
  }

  const fromName = cleanPrintableText(catalog.name)
    .replace(/\(20\d{2}(?:[-_ ]\d{2})?\)/g, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  const fromId = humanizeCatalogId(catalog.id || '');
  const known = detectKnown2RFamily(fromName) || detectKnown2RFamily(fromId);
  if (known) return known;

  const candidate = (/[a-zA-Z0-9áéíóúÁÉÍÓÚñÑ]{2,}/.test(fromName) ? fromName : fromId) || '';
  const desc = extractMotorcycleDescriptor(candidate);
  if (desc.modelFamily && desc.modelFamily !== 'Otros') return desc.modelFamily;

  const firstWord = candidate.split(/\s+/).find((w) => /[a-zA-Z0-9áéíóúÁÉÍÓÚñÑ]{2,}/.test(w)) || 'Otros';
  return firstWord.charAt(0).toUpperCase() + firstWord.slice(1);
}

export function getDistinctModelFamilies(catalogs: CatalogMeta[]): string[] {
  const set = new Set<string>();
  for (const c of catalogs) {
    set.add(inferModelFamily(c));
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'es'));
}

export function sortCatalogsByFamily(catalogs: CatalogMeta[]): CatalogMeta[] {
  return [...catalogs].sort((a, b) => {
    const fDiff = inferModelFamily(a).localeCompare(inferModelFamily(b), 'es');
    if (fDiff !== 0) return fDiff;
    const nDiff = a.name.localeCompare(b.name, 'es');
    if (nDiff !== 0) return nDiff;
    return String(a.revision || a.year || '').localeCompare(String(b.revision || b.year || ''), 'es');
  });
}

export function countUnsupportedNon2RCatalogs(data: unknown): number {
  if (!data || typeof data !== 'object') return 0;
  const obj = data as {catalogs?: Array<{segment?: string}>};
  if (!Array.isArray(obj.catalogs)) return 0;
  return obj.catalogs.filter((c) => c && c.segment && c.segment !== '2R').length;
}

export function validateMasterIndex(data: unknown): MasterCatalogIndex {
  if (!data || typeof data !== 'object') {
    throw new Error('El archivo JSON no contiene un objeto válido.');
  }
  const obj = data as Partial<MasterCatalogIndex>;
  if (!Array.isArray(obj.catalogs) || !Array.isArray(obj.plates) || !Array.isArray(obj.parts)) {
    throw new Error('Faltan arreglos requeridos (catalogs, plates, parts) en catalog_index.json.');
  }
  const allowedCatalogs = obj.catalogs
    .filter((c): c is CatalogMeta => Boolean(c) && (!c.segment || c.segment === '2R'))
    .map((c) => {
      const cleanedName = inferCatalogDisplayName(c);
      return {
        ...c,
        name: cleanedName,
        segment: '2R' as Segment,
        modelFamily: inferModelFamily({...c, name: cleanedName}),
      };
    });
  const allowedCatalogIds = new Set(allowedCatalogs.map((c) => c.id));
  const allowedPlates = obj.plates
    .filter((pl) => allowedCatalogIds.has(pl.catalogId))
    .map((pl) => {
      const titleEs = cleanPrintableText(pl.titleEs);
      const titleEn = cleanPrintableText(pl.titleEn);
      return {
        ...pl,
        titleEn,
        titleEs: titleEs || titleEn,
      };
    });
  const allowedPlateIds = new Set(allowedPlates.map((pl) => pl.id));

  const droppedByCatalog = new Map<string, number>();
  const cleanedParts = obj.parts
    .filter((p) => {
      if (!allowedCatalogIds.has(p.catalogId) || !allowedPlateIds.has(p.plateId)) return false;
      const normCode = normalizePartCode(p.code);
      const fig = String(p.figNo || '').trim();
      const dEs = cleanPrintableText(p.descEs);
      const dEn = cleanPrintableText(p.descEn);
      // Drop phantom rows produced by older parser when English descriptions shifted left into x < 515
      if (!fig && !/\d/.test(normCode) && !dEs && !dEn && normCode.length >= 6) {
        droppedByCatalog.set(p.catalogId, (droppedByCatalog.get(p.catalogId) || 0) + 1);
        return false;
      }
      return true;
    })
    .map((p) => {
      const qty = p.qty || {};
      const hasStd = isQtyActive(qty.std);
      return {
        ...p,
        code: normalizePartCode(p.code),
        qty: hasStd ? {std: String(qty.std).trim(), ...qty} : qty,
        lpgOnly:
          typeof p.lpgOnly === 'boolean'
            ? p.lpgOnly
            : !hasStd && !isQtyActive(qty.pet) && !isQtyActive(qty.cng) && isQtyActive(qty.lpg),
      };
    });

  const healedCatalogs =
    droppedByCatalog.size === 0
      ? allowedCatalogs
      : allowedCatalogs.map((c) => {
          const dropped = droppedByCatalog.get(c.id);
          if (!dropped) return c;
          const actualCount = cleanedParts.filter((p) => p.catalogId === c.id).length;
          return {...c, partCount: actualCount};
        });

  return {
    schemaVersion: 1,
    generatedAt: typeof obj.generatedAt === 'string' ? obj.generatedAt : new Date().toISOString(),
    catalogs: sortCatalogsByFamily(healedCatalogs),
    plates: allowedPlates,
    parts: cleanedParts,
    replacements: Array.isArray(obj.replacements)
      ? obj.replacements
          .filter((r) => allowedCatalogIds.has(r.catalogId))
          .map((r) => ({
            ...r,
            oldCode: r.oldCode ? normalizePartCode(r.oldCode) : '',
            newCode: r.newCode ? normalizePartCode(r.newCode) : '',
          }))
      : [],
    kits: Array.isArray(obj.kits)
      ? obj.kits
          .filter((k) => allowedCatalogIds.has(k.catalogId))
          .map((k) => ({
            ...k,
            kitCode: normalizePartCode(k.kitCode),
            items: Array.isArray(k.items)
              ? k.items.map((it) => ({...it, code: normalizePartCode(it.code)}))
              : [],
          }))
      : [],
  };
}

/**
 * Fusiona un catálogo o lote JSON nuevo dentro del índice actual reemplazando
 * únicamente los catálogos cuyo `id` coincida (conservando el resto intacto).
 */
export function mergeMasterIndexes(
  existing: MasterCatalogIndex | null,
  incoming: MasterCatalogIndex,
): {merged: MasterCatalogIndex; addedCount: number; updatedCount: number} {
  const validIncoming = validateMasterIndex(incoming);
  if (!existing) {
    return {
      merged: validIncoming,
      addedCount: validIncoming.catalogs.length,
      updatedCount: 0,
    };
  }

  const existingIds = new Set(existing.catalogs.map((c) => c.id));
  const incomingIds = new Set(validIncoming.catalogs.map((c) => c.id));

  let addedCount = 0;
  let updatedCount = 0;
  for (const id of incomingIds) {
    if (existingIds.has(id)) updatedCount += 1;
    else addedCount += 1;
  }

  const keptCatalogs = existing.catalogs.filter((c) => !incomingIds.has(c.id));
  const keptPlates = existing.plates.filter((p) => !incomingIds.has(p.catalogId));
  const keptParts = existing.parts.filter((p) => !incomingIds.has(p.catalogId));
  const keptReplacements = existing.replacements.filter((r) => !incomingIds.has(r.catalogId));
  const keptKits = existing.kits.filter((k) => !incomingIds.has(k.catalogId));

  const merged = validateMasterIndex({
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    catalogs: [...keptCatalogs, ...validIncoming.catalogs],
    plates: [...keptPlates, ...validIncoming.plates],
    parts: [...keptParts, ...validIncoming.parts],
    replacements: [...keptReplacements, ...validIncoming.replacements],
    kits: [...keptKits, ...validIncoming.kits],
  });

  return {merged, addedCount, updatedCount};
}

export interface SearchOptions {
  segment?: SegmentFilter;
  modelFamily?: string;
  fuel?: FuelFilter;
  onlyWithReplacement?: boolean;
  onlyInKit?: boolean;
  onlyWithNotes?: boolean;
  limit?: number;
}

export interface IndexedPartMeta {
  entry: PartEntry;
  catalog: CatalogMeta;
  plate: PlateInfo;
  groupKey: string;
  strippedCode: string;
  searchHay: string;
  descHay: string;
}

export interface PrecomputedMaps {
  catalogMap: Map<string, CatalogMeta>;
  plateMap: Map<string, PlateInfo>;
  catalogPlatesMap: Map<string, PlateInfo[]>;
  platePartsMap: Map<string, PartEntry[]>;
  partsByGroupKey: Map<string, PartEntry[]>;
  indexedParts: IndexedPartMeta[];
  lpgOnlyCount: number;
  notesCount: number;
  replacedByMap: Map<string, PartReplacement[]>;
  replacesMap: Map<string, PartReplacement[]>;
  inKitMap: Map<string, KitDefinition[]>;
  kitByCode: Map<string, KitDefinition>;
}

const SEGMENT_ORDER: Record<Segment, number> = {
  '2R': 0,
  '3R': 1,
  '4R': 2,
};

function parseLeadingNum(raw?: string): number {
  const m = String(raw || '').match(/\d+/);
  return m ? Number(m[0]) : Number.MAX_SAFE_INTEGER;
}

export function sortOccurrences(occurrences: PartOccurrence[]): PartOccurrence[] {
  return [...occurrences].sort((a, b) => {
    const segDiff = (SEGMENT_ORDER[a.catalog.segment] ?? 9) - (SEGMENT_ORDER[b.catalog.segment] ?? 9);
    if (segDiff !== 0) return segDiff;
    const famDiff = inferModelFamily(a.catalog).localeCompare(inferModelFamily(b.catalog), 'es');
    if (famDiff !== 0) return famDiff;
    const catDiff = a.catalog.name.localeCompare(b.catalog.name, 'es');
    if (catDiff !== 0) return catDiff;
    const pDiff = parseLeadingNum(a.plate.plateNo) - parseLeadingNum(b.plate.plateNo);
    if (pDiff !== 0) return pDiff;
    const pStr = a.plate.plateNo.localeCompare(b.plate.plateNo, 'es');
    if (pStr !== 0) return pStr;
    const fDiff = parseLeadingNum(a.entry.figNo) - parseLeadingNum(b.entry.figNo);
    if (fDiff !== 0) return fDiff;
    return String(a.entry.figNo || '').localeCompare(String(b.entry.figNo || ''), 'es');
  });
}

function pickCanonicalCode(current: string, candidate: string): string {
  if (candidate.length > current.length) return candidate;
  if (candidate.length === current.length && candidate.localeCompare(current) < 0) return candidate;
  return current;
}

export function buildLookupMaps(index: MasterCatalogIndex): PrecomputedMaps {
  const catalogMap = new Map<string, CatalogMeta>();
  for (const c of index.catalogs) catalogMap.set(c.id, c);

  const plateMap = new Map<string, PlateInfo>();
  const catalogPlatesMap = new Map<string, PlateInfo[]>();
  const plateNormTitle = new Map<string, string>();
  for (const pl of index.plates) {
    plateMap.set(pl.id, pl);
    plateNormTitle.set(pl.id, normalizeText(`${pl.titleEs} ${pl.titleEn}`));
    const arr = catalogPlatesMap.get(pl.catalogId);
    if (arr) {
      arr.push(pl);
    } else {
      catalogPlatesMap.set(pl.catalogId, [pl]);
    }
  }

  const platePartsMap = new Map<string, PartEntry[]>();
  const partsByGroupKey = new Map<string, PartEntry[]>();
  const indexedParts: IndexedPartMeta[] = [];
  let lpgOnlyCount = 0;
  let notesCount = 0;
  for (const entry of index.parts) {
    if (entry.lpgOnly) lpgOnlyCount += 1;
    if (entry.notes && entry.notes.trim()) notesCount += 1;

    const pArr = platePartsMap.get(entry.plateId);
    if (pArr) {
      pArr.push(entry);
    } else {
      platePartsMap.set(entry.plateId, [entry]);
    }

    const strippedCode = stripLeadingZeros(entry.code);
    const groupKey = strippedCode || entry.code;
    const gArr = partsByGroupKey.get(groupKey);
    if (gArr) {
      gArr.push(entry);
    } else {
      partsByGroupKey.set(groupKey, [entry]);
    }

    const catalog = catalogMap.get(entry.catalogId);
    const plate = plateMap.get(entry.plateId);
    if (catalog && plate) {
      const descHay = normalizeText(`${entry.descEs} ${entry.descEn}`);
      const notesNorm = entry.notes ? normalizeText(entry.notes) : '';
      const plateHay = plateNormTitle.get(plate.id) || '';
      const searchHay = `${descHay} ${notesNorm} ${plateHay}`;
      indexedParts.push({
        entry,
        catalog,
        plate,
        groupKey,
        strippedCode,
        searchHay,
        descHay,
      });
    }
  }

  const replacedByMap = new Map<string, PartReplacement[]>();
  const replacesMap = new Map<string, PartReplacement[]>();
  for (const r of index.replacements) {
    if (r.oldCode) {
      const arr = replacedByMap.get(r.oldCode) || [];
      arr.push(r);
      replacedByMap.set(r.oldCode, arr);
      const stripped = stripLeadingZeros(r.oldCode);
      if (stripped !== r.oldCode) {
        const sArr = replacedByMap.get(stripped) || [];
        sArr.push(r);
        replacedByMap.set(stripped, sArr);
      }
    }
    if (r.newCode) {
      const arr = replacesMap.get(r.newCode) || [];
      arr.push(r);
      replacesMap.set(r.newCode, arr);
      const stripped = stripLeadingZeros(r.newCode);
      if (stripped !== r.newCode) {
        const sArr = replacesMap.get(stripped) || [];
        sArr.push(r);
        replacesMap.set(stripped, sArr);
      }
    }
  }

  const kitByCode = new Map<string, KitDefinition>();
  const inKitMap = new Map<string, KitDefinition[]>();
  for (const k of index.kits) {
    kitByCode.set(k.kitCode, k);
    for (const item of k.items) {
      const arr = inKitMap.get(item.code) || [];
      if (!arr.some((x) => x.kitCode === k.kitCode)) arr.push(k);
      inKitMap.set(item.code, arr);
      const stripped = stripLeadingZeros(item.code);
      if (stripped !== item.code) {
        const sArr = inKitMap.get(stripped) || [];
        if (!sArr.some((x) => x.kitCode === k.kitCode)) sArr.push(k);
        inKitMap.set(stripped, sArr);
      }
    }
  }

  return {
    catalogMap,
    plateMap,
    catalogPlatesMap,
    platePartsMap,
    partsByGroupKey,
    indexedParts,
    lpgOnlyCount,
    notesCount,
    replacedByMap,
    replacesMap,
    inKitMap,
    kitByCode,
  };
}

function getUniqueReplacements(map: Map<string, PartReplacement[]>, code: string): PartReplacement[] {
  const raw = [...(map.get(code) || []), ...(map.get(stripLeadingZeros(code)) || [])];
  const seen = new Set<string>();
  const out: PartReplacement[] = [];
  for (const r of raw) {
    const key = `${r.catalogId}|${r.oldCode}|${r.newCode}|${r.date || ''}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(r);
    }
  }
  return out;
}

function getUniqueKits(map: Map<string, KitDefinition[]>, code: string): KitDefinition[] {
  const raw = [...(map.get(code) || []), ...(map.get(stripLeadingZeros(code)) || [])];
  const seen = new Set<string>();
  const out: KitDefinition[] = [];
  for (const k of raw) {
    const key = `${k.catalogId}|${k.kitCode}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(k);
    }
  }
  return out;
}

function computeCodeMatchScore(
  code: string,
  codeStripped: string,
  queryNorm: string,
  queryStripped: string,
): number {
  if (!queryNorm) return 0;
  if (code === queryNorm) return 100;
  if (queryStripped && codeStripped === queryStripped) return 96;
  if (code.startsWith(queryNorm)) return 82;
  if (queryStripped && codeStripped.startsWith(queryStripped)) return 76;
  if (code.includes(queryNorm)) return 62;
  if (queryStripped && codeStripped.length >= 4 && codeStripped.includes(queryStripped)) return 56;
  return 0;
}

function computeTextMatchScorePrecomputed(
  searchHay: string,
  descHay: string,
  queryTokens: string[],
): number {
  if (!queryTokens.length) return 0;
  for (let i = 0; i < queryTokens.length; i++) {
    if (!searchHay.includes(queryTokens[i])) return 0;
  }
  for (let i = 0; i < queryTokens.length; i++) {
    if (!descHay.includes(queryTokens[i])) return 30;
  }
  return 48;
}

export function getSegmentBreakdown(
  occurrences: PartOccurrence[],
): {catalogIds: string[]; segmentCounts: Record<Segment, number>} {
  const seenCatalogs = new Set<string>();
  const segmentCounts: Record<Segment, number> = {'2R': 0, '3R': 0, '4R': 0};
  for (const occ of occurrences) {
    if (!seenCatalogs.has(occ.catalog.id)) {
      seenCatalogs.add(occ.catalog.id);
      segmentCounts[occ.catalog.segment] = (segmentCounts[occ.catalog.segment] || 0) + 1;
    }
  }
  return {catalogIds: Array.from(seenCatalogs), segmentCounts};
}

export function buildPartGroupForCode(
  index: MasterCatalogIndex,
  maps: PrecomputedMaps,
  rawCode: string,
): PartSearchGroup | null {
  const codeNorm = normalizePartCode(rawCode);
  const codeStripped = stripLeadingZeros(codeNorm);
  if (!codeNorm) return null;

  const groupKey = codeStripped || codeNorm;
  const matched = maps.partsByGroupKey.get(groupKey) || [];
  if (!matched.length) return null;

  const occurrences: PartOccurrence[] = [];
  for (const entry of matched) {
    const catalog = maps.catalogMap.get(entry.catalogId);
    const plate = maps.plateMap.get(entry.plateId);
    if (catalog && plate) occurrences.push({entry, catalog, plate});
  }
  if (!occurrences.length) return null;

  const sortedOccurrences = sortOccurrences(occurrences);
  let canonicalCode = sortedOccurrences[0].entry.code;
  for (const o of sortedOccurrences) {
    canonicalCode = pickCanonicalCode(canonicalCode, o.entry.code);
  }
  const first =
    sortedOccurrences.find((o) => o.entry.descEs || o.entry.descEn)?.entry ||
    sortedOccurrences[0].entry;
  const {catalogIds, segmentCounts} = getSegmentBreakdown(sortedOccurrences);
  const pet = sortedOccurrences.some((o) => isQtyActive(o.entry.qty.pet) || isQtyActive(o.entry.qty.std));
  const cng = sortedOccurrences.some((o) => isQtyActive(o.entry.qty.cng));
  const lpg = sortedOccurrences.some((o) => isQtyActive(o.entry.qty.lpg));
  const lpgOnly = sortedOccurrences.some((o) => Boolean(o.entry.lpgOnly));

  return {
    code: canonicalCode,
    descEs: first.descEs || first.descEn,
    descEn: first.descEn || first.descEs,
    occurrences: sortedOccurrences,
    catalogIds,
    catalogCount: catalogIds.length,
    totalCatalogCountAllSegments: catalogIds.length,
    segmentCounts,
    fuels: {pet, cng, lpg, lpgOnly},
    replacedBy: getUniqueReplacements(maps.replacedByMap, canonicalCode),
    replaces: getUniqueReplacements(maps.replacesMap, canonicalCode),
    inKits: getUniqueKits(maps.inKitMap, canonicalCode),
    asKit: maps.kitByCode.get(canonicalCode) || maps.kitByCode.get(codeNorm) || null,
    score: 100,
  };
}

export function searchCatalogIndex(
  index: MasterCatalogIndex,
  maps: PrecomputedMaps,
  rawQuery: string,
  options: SearchOptions = {},
): {groups: PartSearchGroup[]; totalMatches: number} {
  const {
    segment = 'ALL',
    modelFamily = 'ALL',
    fuel = 'ALL',
    onlyWithReplacement = false,
    onlyInKit = false,
    onlyWithNotes = false,
    limit = 60,
  } = options;

  const trimmed = String(rawQuery || '').trim();
  const queryNorm = normalizePartCode(trimmed);
  const queryStripped = stripLeadingZeros(queryNorm);
  const queryTokens = normalizeText(trimmed)
    .split(/\s+/)
    .filter((t) => t.length >= 2);

  const grouped = new Map<
    string,
    {canonicalCode: string; occurrences: PartOccurrence[]; bestScore: number}
  >();
  const allSegmentCatalogsByKey = new Map<string, Set<string>>();
  const trackAllCat = segment !== 'ALL' || modelFamily !== 'ALL';

  const indexedParts = maps.indexedParts;
  for (let i = 0; i < indexedParts.length; i++) {
    const item = indexedParts[i];
    const {entry, catalog, plate, groupKey, strippedCode, searchHay, descHay} = item;

    if (trackAllCat) {
      let catSet = allSegmentCatalogsByKey.get(groupKey);
      if (!catSet) {
        catSet = new Set<string>();
        allSegmentCatalogsByKey.set(groupKey, catSet);
      }
      catSet.add(catalog.id);
      if (segment !== 'ALL' && catalog.segment !== segment) continue;
      if (modelFamily !== 'ALL' && inferModelFamily(catalog) !== modelFamily) continue;
    }

    if (onlyWithNotes && !(entry.notes && entry.notes.trim())) continue;

    let score = 0;
    if (!trimmed) {
      score = 10;
    } else {
      const codeScore =
        queryNorm.length >= 2
          ? computeCodeMatchScore(entry.code, strippedCode, queryNorm, queryStripped)
          : 0;
      const textScore = queryTokens.length
        ? computeTextMatchScorePrecomputed(searchHay, descHay, queryTokens)
        : 0;
      score = codeScore > textScore ? codeScore : textScore;
      if (score === 0) continue;
    }

    const existing = grouped.get(groupKey);
    if (existing) {
      existing.canonicalCode = pickCanonicalCode(existing.canonicalCode, entry.code);
      existing.occurrences.push({entry, catalog, plate});
      if (score > existing.bestScore) existing.bestScore = score;
    } else {
      grouped.set(groupKey, {
        canonicalCode: entry.code,
        occurrences: [{entry, catalog, plate}],
        bestScore: score,
      });
    }
  }

  const results: PartSearchGroup[] = [];
  for (const [groupKey, bucket] of grouped.entries()) {
    const code = bucket.canonicalCode;
    const sortedOccurrences = sortOccurrences(bucket.occurrences);
    const first =
      sortedOccurrences.find((o) => o.entry.descEs || o.entry.descEn)?.entry ||
      sortedOccurrences[0].entry;
    const {catalogIds, segmentCounts} = getSegmentBreakdown(sortedOccurrences);
    const totalCatalogCountAllSegments = trackAllCat
      ? allSegmentCatalogsByKey.get(groupKey)?.size || catalogIds.length
      : catalogIds.length;
    const pet = sortedOccurrences.some((o) => isQtyActive(o.entry.qty.pet) || isQtyActive(o.entry.qty.std));
    const cng = sortedOccurrences.some((o) => isQtyActive(o.entry.qty.cng));
    const lpg = sortedOccurrences.some((o) => isQtyActive(o.entry.qty.lpg));
    const lpgOnly = sortedOccurrences.some((o) => Boolean(o.entry.lpgOnly));

    if (fuel === 'PET' && !pet) continue;
    if (fuel === 'CNG' && !cng) continue;
    if (fuel === 'LPG_ONLY' && !lpgOnly) continue;

    const replacedBy = getUniqueReplacements(maps.replacedByMap, code);
    const replaces = getUniqueReplacements(maps.replacesMap, code);
    const inKits = getUniqueKits(maps.inKitMap, code);
    const asKit = maps.kitByCode.get(code) || null;

    if (onlyWithReplacement && replacedBy.length === 0 && replaces.length === 0) continue;
    if (onlyInKit && inKits.length === 0 && !asKit) continue;

    let bonus = 0;
    if (replacedBy.length || replaces.length) bonus += 2;
    if (inKits.length || asKit) bonus += 2;
    if (lpgOnly) bonus += 1;

    results.push({
      code,
      descEs: first.descEs || first.descEn,
      descEn: first.descEn || first.descEs,
      occurrences: sortedOccurrences,
      catalogIds,
      catalogCount: catalogIds.length,
      totalCatalogCountAllSegments,
      segmentCounts,
      fuels: {pet, cng, lpg, lpgOnly},
      replacedBy,
      replaces,
      inKits,
      asKit,
      score: bucket.bestScore + bonus,
    });
  }

  // Also surface codes that only appear in Kit List or Amendment Sheet
  if (fuel === 'ALL' && !onlyWithNotes) {
    const resultKeys = new Set<string>();
    for (let i = 0; i < results.length; i++) {
      const rk = stripLeadingZeros(results[i].code) || results[i].code;
      resultKeys.add(rk);
    }

    for (const k of index.kits) {
      const catalog = maps.catalogMap.get(k.catalogId);
      if (!catalog) continue;
      if (segment !== 'ALL' && catalog.segment !== segment) continue;
      if (modelFamily !== 'ALL' && inferModelFamily(catalog) !== modelFamily) continue;

      const kitStripped = stripLeadingZeros(k.kitCode);
      const kitKey = kitStripped || k.kitCode;
      if (!onlyWithReplacement && !grouped.has(kitKey) && !resultKeys.has(kitKey)) {
        let score = 0;
        if (!trimmed) {
          score = 8;
        } else {
          const codeScore =
            queryNorm.length >= 2
              ? computeCodeMatchScore(k.kitCode, kitStripped, queryNorm, queryStripped)
              : 0;
          const descHay = normalizeText(
            `${k.kitDescription} ${k.items.map((i) => `${i.code} ${i.description}`).join(' ')}`,
          );
          const textScore = queryTokens.length && queryTokens.every((t) => descHay.includes(t)) ? 44 : 0;
          score = Math.max(codeScore, textScore);
        }
        if (score > 0) {
          resultKeys.add(kitKey);
          results.push({
            code: k.kitCode,
            descEs: k.kitDescription,
            descEn: k.kitDescription,
            occurrences: [],
            catalogIds: [catalog.id],
            catalogCount: 1,
            totalCatalogCountAllSegments: allSegmentCatalogsByKey.get(kitKey)?.size || 1,
            segmentCounts: {
              '2R': catalog.segment === '2R' ? 1 : 0,
              '3R': catalog.segment === '3R' ? 1 : 0,
              '4R': catalog.segment === '4R' ? 1 : 0,
            },
            fuels: {pet: false, cng: false, lpg: false, lpgOnly: false},
            replacedBy: getUniqueReplacements(maps.replacedByMap, k.kitCode),
            replaces: getUniqueReplacements(maps.replacesMap, k.kitCode),
            inKits: getUniqueKits(maps.inKitMap, k.kitCode),
            asKit: k,
            score: score + 2,
          });
        }
      }

      if (!onlyWithReplacement) {
        for (const item of k.items) {
          const itemStripped = stripLeadingZeros(item.code);
          const itemKey = itemStripped || item.code;
          if (!item.code || grouped.has(itemKey) || resultKeys.has(itemKey)) continue;
          let score = 0;
          if (!trimmed) {
            if (!onlyInKit) continue;
            score = 6;
          } else {
            const codeScore =
              queryNorm.length >= 2
                ? computeCodeMatchScore(item.code, itemStripped, queryNorm, queryStripped)
                : 0;
            const textScore =
              queryTokens.length &&
              queryTokens.every((t) => normalizeText(item.description).includes(t))
                ? 40
                : 0;
            score = Math.max(codeScore, textScore);
          }
          if (score > 0) {
            resultKeys.add(itemKey);
            results.push({
              code: item.code,
              descEs: item.description,
              descEn: item.description,
              occurrences: [],
              catalogIds: [catalog.id],
              catalogCount: 1,
              totalCatalogCountAllSegments: allSegmentCatalogsByKey.get(itemKey)?.size || 1,
              segmentCounts: {
                '2R': catalog.segment === '2R' ? 1 : 0,
                '3R': catalog.segment === '3R' ? 1 : 0,
                '4R': catalog.segment === '4R' ? 1 : 0,
              },
              fuels: {pet: false, cng: false, lpg: false, lpgOnly: false},
              replacedBy: getUniqueReplacements(maps.replacedByMap, item.code),
              replaces: getUniqueReplacements(maps.replacesMap, item.code),
              inKits: getUniqueKits(maps.inKitMap, item.code),
              asKit: maps.kitByCode.get(item.code) || null,
              score: score + 1,
            });
          }
        }
      }
    }

    if (!onlyInKit) {
      for (const rep of index.replacements) {
        const catalog = maps.catalogMap.get(rep.catalogId);
        if (!catalog) continue;
        if (segment !== 'ALL' && catalog.segment !== segment) continue;
        if (modelFamily !== 'ALL' && inferModelFamily(catalog) !== modelFamily) continue;
        const candidates = [rep.oldCode, rep.newCode].filter(Boolean);
        for (const repCode of candidates) {
          const repStripped = stripLeadingZeros(repCode);
          const repKey = repStripped || repCode;
          if (grouped.has(repKey) || resultKeys.has(repKey)) continue;
          let score = 0;
          if (!trimmed) {
            if (!onlyWithReplacement) continue;
            score = 6;
          } else {
            const codeScore =
              queryNorm.length >= 2
                ? computeCodeMatchScore(repCode, repStripped, queryNorm, queryStripped)
                : 0;
            const descHay = normalizeText(`${rep.description || ''} ${rep.remarks || ''}`);
            const textScore = queryTokens.length && queryTokens.every((t) => descHay.includes(t)) ? 36 : 0;
            score = Math.max(codeScore, textScore);
          }
          if (score > 0) {
            resultKeys.add(repKey);
            results.push({
              code: repCode,
              descEs: rep.description || 'Pieza en hoja de reemplazos',
              descEn: rep.description || 'Amendment Sheet part',
              occurrences: [],
              catalogIds: [catalog.id],
              catalogCount: 1,
              totalCatalogCountAllSegments: allSegmentCatalogsByKey.get(repKey)?.size || 1,
              segmentCounts: {
                '2R': catalog.segment === '2R' ? 1 : 0,
                '3R': catalog.segment === '3R' ? 1 : 0,
                '4R': catalog.segment === '4R' ? 1 : 0,
              },
              fuels: {pet: false, cng: false, lpg: false, lpgOnly: false},
              replacedBy: getUniqueReplacements(maps.replacedByMap, repCode),
              replaces: getUniqueReplacements(maps.replacesMap, repCode),
              inKits: getUniqueKits(maps.inKitMap, repCode),
              asKit: maps.kitByCode.get(repCode) || null,
              score: score + 1,
            });
          }
        }
      }
    }
  }

  results.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.code.localeCompare(b.code);
  });

  return {
    groups: results.slice(0, limit),
    totalMatches: results.length,
  };
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function parseCodeFromQueryString(search: string): string {
  const params = new URLSearchParams(search || '');
  return (params.get('q') || params.get('code') || '').trim();
}
