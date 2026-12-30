import type {
  CatalogMeta,
  FuelFilter,
  MasterCatalogIndex,
  PartEntry,
  PartOccurrence,
  PlateInfo,
  VehicleSystemId,
  VehicleSystemMeta,
} from '../types/catalog';
import {
  inferModelFamily,
  isQtyActive,
  normalizeText,
  type PrecomputedMaps,
  stripLeadingZeros,
} from './searchLogic';

export const VEHICLE_SYSTEMS: VehicleSystemMeta[] = [
  {
    id: 'motor_valvulas',
    label: 'Motor y Válvulas',
    shortLabel: 'Motor',
    description: 'Cabeza, cilindro, pistón, válvulas, árbol de levas, cigüeñal, cárter, embrague y bomba de aceite.',
  },
  {
    id: 'transmision_cambios',
    label: 'Transmisión y Cambios',
    shortLabel: 'Transmisión',
    description: 'Engranes, flechas, selector, tambor de cambios, cadena y sprocket.',
  },
  {
    id: 'combustible_aire',
    label: 'Combustible, Aire y SAI',
    shortLabel: 'Combustible',
    description: 'Carburador, filtro de aire, tanque de gasolina, cánister EVAP y sistema SAI.',
  },
  {
    id: 'escape',
    label: 'Escape / Silenciador',
    shortLabel: 'Escape',
    description: 'Mofle, silenciador, protectores térmicos y empaque de escape.',
  },
  {
    id: 'frenos',
    label: 'Frenos',
    shortLabel: 'Frenos',
    description: 'Bomba delantera, cáliper, disco, pedal trasero, zapata y balatas.',
  },
  {
    id: 'suspension_direccion',
    label: 'Suspensión y Dirección',
    shortLabel: 'Suspensión',
    description: 'Barras/horquilla delantera, amortiguadores traseros, manubrio y dirección.',
  },
  {
    id: 'ruedas_llantas',
    label: 'Ruedas, Mazas y Llantas',
    shortLabel: 'Ruedas',
    description: 'Llantas, cámaras, rines, maza delantera y maza trasera.',
  },
  {
    id: 'electrico_iluminacion',
    label: 'Eléctrico e Iluminación',
    shortLabel: 'Eléctrico',
    description: 'Magneto, CDI, bujía, marcha, velocímetro, faro, calavera, direccionales, batería y mandos.',
  },
  {
    id: 'carroceria_plasticos',
    label: 'Carrocería y Calcomanías',
    shortLabel: 'Carrocería',
    description: 'Salpicaderas, asiento, tapas laterales, cubrecadena, defensas, partes pintadas y calcomanías.',
  },
  {
    id: 'chasis_soportes',
    label: 'Chasis, Soportes y Chicotes',
    shortLabel: 'Chasis',
    description: 'Cuadro/chasis, herrajes, horquilla trasera (tijera), posapiés, paradores y chicotes.',
  },
  {
    id: 'herramientas_accesorios',
    label: 'Herramientas y Accesorios',
    shortLabel: 'Accesorios',
    description: 'Kit de herramienta, parabrisas y accesorios varios.',
  },
];

export const VEHICLE_SYSTEM_MAP: Record<VehicleSystemId, VehicleSystemMeta> = VEHICLE_SYSTEMS.reduce(
  (acc, sys) => {
    acc[sys.id] = sys;
    return acc;
  },
  {} as Record<VehicleSystemId, VehicleSystemMeta>,
);

// Evaluado primero sobre titleEs para corregir errores de título EN en PDFs origen
// (p. ej. Avenger Lám. 17: EN "Oil Pump" vs ES "CARBURADOR", Lám. 18: ES "SISTEMA SAI").
const SYSTEM_RULES: Array<{id: VehicleSystemId; re: RegExp}> = [
  {
    id: 'combustible_aire',
    re: /carburador|carburet|inyeccion de aire secundario|\bsai\b|canister|\bevap\b|filtro de aire|air filter|tanque de combustible|petrol tank|fuel tank/,
  },
  {
    id: 'escape',
    re: /mofle|silenciador|silencer|escape|exhaust|muffler/,
  },
  {
    id: 'frenos',
    re: /freno|balata|zapata|caliper|disco.*freno|cil\.?\s*maestro|bomba de freno|brake|master cyl/,
  },
  {
    id: 'ruedas_llantas',
    re: /llanta|camara.*rin|\brin\b|maza delantera|maza trasera|wheel|tyre|tire|\bhub\b/,
  },
  {
    id: 'electrico_iluminacion',
    re: /magneto|\bcdi\b|c\.d\.i\.|bujia|bobina|marcha|motor de arranque|starter|velocimetro|tablero|speedometer|faro|head\s*lamp|calavera|tail\s*light|direccional|indicator|electric|arnes|harness|bateria|switch|ignicion|mando|claxon|horn/,
  },
  {
    id: 'suspension_direccion',
    re: /barras|suspension delantera|front fork|amortiguador|shock|manubrio|handle\s*bar|direccion|steering/,
  },
  {
    id: 'transmision_cambios',
    re: /transmision|transmission|tambor selector|change drum|cambio de velocidades|gear change|cadena.*sprocket|sprocket/,
  },
  {
    id: 'herramientas_accesorios',
    re: /herramienta|tool\s*kit|parabrisas|wind\s*shield|accesorio/,
  },
  {
    id: 'carroceria_plasticos',
    re: /salpicadera|mudguard|fender|asiento|seat|agarradera|tapas? lateral|cubrecadena|side cover|chain cover|defensa|guard|partes pintadas|painted parts|calcomania|decal|espejo|mirror/,
  },
  {
    id: 'chasis_soportes',
    re: /chasis|cuadro|frame|herraje|tijera|horquilla trasera|swing arm|posapie|foot rest|parador|\bstand\b|chicote|cable/,
  },
  {
    id: 'motor_valvulas',
    re: /motor|engine|cabeza|cylinder head|tapa.*cilindro|punteria|valvula|balancin|valve|arbol de levas|camshaft|tensioner|tensor|cilindro|piston|ciguen|crankshaft|balancero|balancer|carter|crankcase|tapa lateral derecha|clutch|embrague|bomba de aceite|oil pump/,
  },
];

export function classifyPlateSystem(plate: Pick<PlateInfo, 'titleEs' | 'titleEn'>): VehicleSystemId {
  const esNorm = normalizeText(plate.titleEs || '');
  const enNorm = normalizeText(plate.titleEn || '');

  // Priorizar siempre título en español (corrige inconsistencias del encabezado inglés en PDFs origen)
  if (esNorm) {
    for (const rule of SYSTEM_RULES) {
      if (rule.re.test(esNorm)) return rule.id;
    }
  }
  if (enNorm) {
    for (const rule of SYSTEM_RULES) {
      if (rule.re.test(enNorm)) return rule.id;
    }
  }
  return 'herramientas_accesorios';
}

export function getShortCatalogLabel(catalog: CatalogMeta): string {
  const raw = catalog.version
    ? `${inferModelFamily(catalog)} ${catalog.version}`
    : catalog.name.replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
  const compact = raw.replace(/\bBSIV\b/i, 'BSIV').trim();
  return compact.length > 18 ? `${compact.slice(0, 17)}…` : compact;
}

export interface SystemPartRef {
  groupKey: string;
  code: string;
  descEs: string;
  descEn: string;
  lpgOnly: boolean;
  pet: boolean;
  cng: boolean;
  lpg: boolean;
  entry: PartEntry;
  plate: PlateInfo;
  catalog: CatalogMeta;
}

export interface ComparisonIndex {
  byCatalogSystem: Map<string, Map<VehicleSystemId, Map<string, SystemPartRef>>>;
  allByCatalog: Map<string, Map<string, SystemPartRef & {systemId: VehicleSystemId}>>;
  plateSystemMap: Map<string, VehicleSystemId>;
}

function matchesFuelFilter(entry: PartEntry, fuel: FuelFilter): boolean {
  if (fuel === 'ALL') return true;
  const pet = isQtyActive(entry.qty?.pet) || isQtyActive(entry.qty?.std);
  const cng = isQtyActive(entry.qty?.cng);
  const lpg = isQtyActive(entry.qty?.lpg);
  const lpgOnly = Boolean(entry.lpgOnly);
  if (fuel === 'PET') return pet;
  if (fuel === 'CNG') return cng;
  if (fuel === 'LPG_ONLY') return lpgOnly;
  return true;
}

function pickCanonical(current: string, candidate: string): string {
  if (candidate.length > current.length) return candidate;
  if (candidate.length === current.length && candidate.localeCompare(current) < 0) return candidate;
  return current;
}

export function buildComparisonIndex(
  index: MasterCatalogIndex,
  maps: PrecomputedMaps,
  fuel: FuelFilter = 'ALL',
): ComparisonIndex {
  const plateSystemMap = new Map<string, VehicleSystemId>();
  for (const plate of index.plates) {
    plateSystemMap.set(plate.id, classifyPlateSystem(plate));
  }

  const byCatalogSystem = new Map<string, Map<VehicleSystemId, Map<string, SystemPartRef>>>();
  const allByCatalog = new Map<string, Map<string, SystemPartRef & {systemId: VehicleSystemId}>>();

  for (const cat of index.catalogs) {
    byCatalogSystem.set(cat.id, new Map());
    allByCatalog.set(cat.id, new Map());
  }

  for (const entry of index.parts) {
    if (!matchesFuelFilter(entry, fuel)) continue;
    const catalog = maps.catalogMap.get(entry.catalogId);
    const plate = maps.plateMap.get(entry.plateId);
    if (!catalog || !plate) continue;

    const systemId = plateSystemMap.get(plate.id) || 'herramientas_accesorios';
    const groupKey = stripLeadingZeros(entry.code) || entry.code;
    if (!groupKey) continue;

    const pet = isQtyActive(entry.qty?.pet) || isQtyActive(entry.qty?.std);
    const cng = isQtyActive(entry.qty?.cng);
    const lpg = isQtyActive(entry.qty?.lpg);
    const lpgOnly = Boolean(entry.lpgOnly);

    let sysMap = byCatalogSystem.get(catalog.id);
    if (!sysMap) {
      sysMap = new Map();
      byCatalogSystem.set(catalog.id, sysMap);
    }
    let partsMap = sysMap.get(systemId);
    if (!partsMap) {
      partsMap = new Map();
      sysMap.set(systemId, partsMap);
    }

    const existing = partsMap.get(groupKey);
    if (existing) {
      existing.code = pickCanonical(existing.code, entry.code);
      existing.lpgOnly = existing.lpgOnly || lpgOnly;
      existing.pet = existing.pet || pet;
      existing.cng = existing.cng || cng;
      existing.lpg = existing.lpg || lpg;
    } else {
      partsMap.set(groupKey, {
        groupKey,
        code: entry.code,
        descEs: entry.descEs || entry.descEn,
        descEn: entry.descEn || entry.descEs,
        lpgOnly,
        pet,
        cng,
        lpg,
        entry,
        plate,
        catalog,
      });
    }

    const catAll = allByCatalog.get(catalog.id)!;
    const existingAll = catAll.get(groupKey);
    if (existingAll) {
      existingAll.code = pickCanonical(existingAll.code, entry.code);
      existingAll.lpgOnly = existingAll.lpgOnly || lpgOnly;
      existingAll.pet = existingAll.pet || pet;
      existingAll.cng = existingAll.cng || cng;
      existingAll.lpg = existingAll.lpg || lpg;
    } else {
      catAll.set(groupKey, {
        groupKey,
        code: entry.code,
        descEs: entry.descEs || entry.descEn,
        descEn: entry.descEn || entry.descEs,
        lpgOnly,
        pet,
        cng,
        lpg,
        entry,
        plate,
        catalog,
        systemId,
      });
    }
  }

  return {byCatalogSystem, allByCatalog, plateSystemMap};
}

export interface VsBaseCell {
  catalogId: string;
  sharedCount: number;
  targetCount: number;
  pctOfBase: number;
}

export interface VsBaseRow {
  system: VehicleSystemMeta;
  baseCount: number;
  cells: VsBaseCell[];
}

export interface VsBaseMatrixResult {
  baseCatalogId: string;
  targetCatalogIds: string[];
  rows: VsBaseRow[];
  baseTotalUnique: number;
  totalSharedByTarget: Record<string, number>;
  totalTargetUnique: Record<string, number>;
}

export function computeVsBaseMatrix(
  compIndex: ComparisonIndex,
  baseCatalogId: string,
  targetCatalogIds: string[],
): VsBaseMatrixResult {
  const baseSysMap = compIndex.byCatalogSystem.get(baseCatalogId);
  const rows: VsBaseRow[] = [];

  for (const system of VEHICLE_SYSTEMS) {
    const baseParts = baseSysMap?.get(system.id);
    const baseCount = baseParts ? baseParts.size : 0;

    const cells: VsBaseCell[] = targetCatalogIds.map((targetId) => {
      const targetParts = compIndex.byCatalogSystem.get(targetId)?.get(system.id);
      const targetCount = targetParts ? targetParts.size : 0;
      let sharedCount = 0;
      if (baseParts && targetParts && baseCount > 0 && targetCount > 0) {
        for (const key of baseParts.keys()) {
          if (targetParts.has(key)) sharedCount += 1;
        }
      }
      const pctOfBase = baseCount > 0 ? Math.round((sharedCount / baseCount) * 100) : 0;
      return {catalogId: targetId, sharedCount, targetCount, pctOfBase};
    });

    rows.push({system, baseCount, cells});
  }

  const baseAll = compIndex.allByCatalog.get(baseCatalogId);
  const baseTotalUnique = baseAll ? baseAll.size : 0;
  const totalSharedByTarget: Record<string, number> = {};
  const totalTargetUnique: Record<string, number> = {};

  for (const targetId of targetCatalogIds) {
    const targetAll = compIndex.allByCatalog.get(targetId);
    totalTargetUnique[targetId] = targetAll ? targetAll.size : 0;
    let shared = 0;
    if (baseAll && targetAll) {
      for (const key of baseAll.keys()) {
        if (targetAll.has(key)) shared += 1;
      }
    }
    totalSharedByTarget[targetId] = shared;
  }

  return {
    baseCatalogId,
    targetCatalogIds,
    rows,
    baseTotalUnique,
    totalSharedByTarget,
    totalTargetUnique,
  };
}

export interface PairwiseMatrixCell {
  rowCatalogId: string;
  colCatalogId: string;
  sharedCount: number;
  rowCount: number;
  colCount: number;
  isSelf: boolean;
  pctOfRow: number;
}

export function computePairwiseMatrix(
  compIndex: ComparisonIndex,
  catalogIds: string[],
  systemFilter: VehicleSystemId | 'ALL',
): PairwiseMatrixCell[][] {
  const getMap = (catId: string): Map<string, SystemPartRef> | undefined =>
    systemFilter === 'ALL'
      ? compIndex.allByCatalog.get(catId)
      : compIndex.byCatalogSystem.get(catId)?.get(systemFilter);

  const maps = catalogIds.map((id) => getMap(id));

  return catalogIds.map((rowId, rIdx) => {
    const rowMap = maps[rIdx];
    const rowCount = rowMap ? rowMap.size : 0;
    return catalogIds.map((colId, cIdx) => {
      const colMap = maps[cIdx];
      const colCount = colMap ? colMap.size : 0;
      const isSelf = rowId === colId;
      let sharedCount = 0;
      if (isSelf) {
        sharedCount = rowCount;
      } else if (rowMap && colMap && rowCount > 0 && colCount > 0) {
        const [smaller, larger] = rowCount <= colCount ? [rowMap, colMap] : [colMap, rowMap];
        for (const key of smaller.keys()) {
          if (larger.has(key)) sharedCount += 1;
        }
      }
      const pctOfRow = rowCount > 0 ? Math.round((sharedCount / rowCount) * 100) : 0;
      return {
        rowCatalogId: rowId,
        colCatalogId: colId,
        sharedCount,
        rowCount,
        colCount,
        isSelf,
        pctOfRow,
      };
    });
  });
}

export interface SharedPartBreakdownItem {
  groupKey: string;
  code: string;
  descEs: string;
  descEn: string;
  lpgOnly: boolean;
  systemId: VehicleSystemId;
  occA: PartOccurrence;
  occB: PartOccurrence;
}

export function getSharedPartsBreakdown(
  compIndex: ComparisonIndex,
  catalogAId: string,
  catalogBId: string,
  systemFilter: VehicleSystemId | 'ALL',
): SharedPartBreakdownItem[] {
  const mapA =
    systemFilter === 'ALL'
      ? compIndex.allByCatalog.get(catalogAId)
      : compIndex.byCatalogSystem.get(catalogAId)?.get(systemFilter);
  const mapB =
    systemFilter === 'ALL'
      ? compIndex.allByCatalog.get(catalogBId)
      : compIndex.byCatalogSystem.get(catalogBId)?.get(systemFilter);

  if (!mapA || !mapB) return [];

  const items: SharedPartBreakdownItem[] = [];
  for (const [key, refA] of mapA.entries()) {
    const refB = mapB.get(key);
    if (!refB) continue;
    const canonical = pickCanonical(refA.code, refB.code);
    const sysId =
      systemFilter === 'ALL'
        ? (refA as SystemPartRef & {systemId: VehicleSystemId}).systemId
        : systemFilter;
    items.push({
      groupKey: key,
      code: canonical,
      descEs: refA.descEs || refB.descEs || refA.descEn,
      descEn: refA.descEn || refB.descEn || refA.descEs,
      lpgOnly: refA.lpgOnly || refB.lpgOnly,
      systemId: sysId,
      occA: {entry: refA.entry, plate: refA.plate, catalog: refA.catalog},
      occB: {entry: refB.entry, plate: refB.plate, catalog: refB.catalog},
    });
  }

  items.sort((a, b) => a.code.localeCompare(b.code));
  return items;
}
