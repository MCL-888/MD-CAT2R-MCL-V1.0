import React, {useEffect, useMemo, useState} from 'react';
import type {
  FuelFilter,
  MasterCatalogIndex,
  PartOccurrence,
  VehicleSystemId,
} from '../types/catalog';
import {SEGMENT_META} from '../types/catalog';
import {
  buildComparisonIndex,
  classifyPlateSystem,
  computePairwiseMatrix,
  computeVsBaseMatrix,
  getSharedPartsBreakdown,
  getShortCatalogLabel,
  VEHICLE_SYSTEM_MAP,
  VEHICLE_SYSTEMS,
} from '../services/compareLogic';
import {
  getDistinctModelFamilies,
  getPrimaryQty,
  inferModelFamily,
  isQtyActive,
  normalizePartCode,
  normalizeText,
  type PrecomputedMaps,
  sortCatalogsByFamily,
} from '../services/searchLogic';
import {CopyCodeButton} from './CopyCodeButton';

interface CompareViewProps {
  index: MasterCatalogIndex;
  maps: PrecomputedMaps;
  onOpenOccurrence: (occ: PartOccurrence, origin: 'comparar') => void;
  onSearchCode: (code: string) => void;
  onOpenSettings?: () => void;
  onNotify?: (msg: string) => void;
}

type MatrixMode = 'vs_base' | 'pairwise';

interface BreakdownSelection {
  catalogAId: string;
  catalogBId: string;
  systemFilter: VehicleSystemId | 'ALL';
}

function getHeatLevel(sharedCount: number, pct: number): number {
  if (sharedCount <= 0) return 0;
  if (pct >= 65) return 4;
  if (pct >= 40) return 3;
  if (pct >= 18) return 2;
  return 1;
}

function formatQtySummary(occ: PartOccurrence, hasFuelVariants: boolean): string {
  if (!hasFuelVariants) {
    return `Cant.: ${getPrimaryQty(occ.entry.qty)}`;
  }
  const parts = [
    isQtyActive(occ.entry.qty?.pet) ? `P:${String(occ.entry.qty.pet).trim()}` : '',
    isQtyActive(occ.entry.qty?.cng) ? `C:${String(occ.entry.qty.cng).trim()}` : '',
    isQtyActive(occ.entry.qty?.lpg) ? `G:${String(occ.entry.qty.lpg).trim()}` : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' ') : '—';
}

export const CompareView: React.FC<CompareViewProps> = ({
  index,
  maps,
  onOpenOccurrence,
  onSearchCode,
  onOpenSettings,
  onNotify,
}) => {
  const [mode, setMode] = useState<MatrixMode>('vs_base');
  const [fuel, setFuel] = useState<FuelFilter>('ALL');
  const [pairwiseSystem, setPairwiseSystem] = useState<VehicleSystemId | 'ALL'>('ALL');
  const [hideZeroRows, setHideZeroRows] = useState<boolean>(false);
  const [selectorOpen, setSelectorOpen] = useState<boolean>(false);
  const [activeFamilyPreset, setActiveFamilyPreset] = useState<string>('ALL');

  const hasFuelVariants = useMemo(
    () =>
      index.parts.some(
        (p) => isQtyActive(p.qty?.cng) || isQtyActive(p.qty?.lpg) || Boolean(p.lpgOnly),
      ),
    [index.parts],
  );

  const sortedCatalogs = useMemo(() => sortCatalogsByFamily(index.catalogs), [index.catalogs]);
  const families = useMemo(() => getDistinctModelFamilies(sortedCatalogs), [sortedCatalogs]);

  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    sortedCatalogs.map((c) => c.id),
  );
  const [baseCatalogId, setBaseCatalogId] = useState<string>(() => sortedCatalogs[0]?.id || '');

  // Sync selectedIds when catalog index changes (e.g., JSON merge/import)
  useEffect(() => {
    const validIds = new Set(sortedCatalogs.map((c) => c.id));
    setSelectedIds((prev) => {
      const kept = prev.filter((id) => validIds.has(id));
      return kept.length > 0 ? kept : sortedCatalogs.map((c) => c.id);
    });
    if (!validIds.has(baseCatalogId)) {
      setBaseCatalogId(sortedCatalogs[0]?.id || '');
    }
  }, [sortedCatalogs, baseCatalogId]);

  const [breakdown, setBreakdown] = useState<BreakdownSelection | null>(null);
  const [breakdownQuery, setBreakdownQuery] = useState<string>('');

  useEffect(() => {
    if (!breakdown) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setBreakdown(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [breakdown]);

  const compIndex = useMemo(
    () => buildComparisonIndex(index, maps, hasFuelVariants ? fuel : 'ALL'),
    [index, maps, fuel, hasFuelVariants],
  );

  // Single-catalog summary by 2R system for graceful empty state
  const singleCatalogSystemCounts = useMemo(() => {
    if (sortedCatalogs.length >= 2) return [];
    const plateCounts = new Map<VehicleSystemId, number>();
    const partCounts = new Map<VehicleSystemId, number>();
    for (const pl of index.plates) {
      const sys = classifyPlateSystem(pl);
      plateCounts.set(sys, (plateCounts.get(sys) || 0) + 1);
    }
    for (const part of index.parts) {
      const pl = maps.plateMap.get(part.plateId);
      if (!pl) continue;
      const sys = classifyPlateSystem(pl);
      partCounts.set(sys, (partCounts.get(sys) || 0) + 1);
    }
    return VEHICLE_SYSTEMS.map((sys) => ({
      system: sys,
      plates: plateCounts.get(sys.id) || 0,
      parts: partCounts.get(sys.id) || 0,
    }));
  }, [sortedCatalogs.length, index.plates, index.parts, maps.plateMap]);

  const visibleCatalogIds = useMemo(() => {
    if (activeFamilyPreset === 'ALL' || activeFamilyPreset === 'CUSTOM') {
      return selectedIds;
    }
    const allowed = new Set(
      sortedCatalogs
        .filter((c) => inferModelFamily(c) === activeFamilyPreset)
        .map((c) => c.id),
    );
    return selectedIds.filter((id) => allowed.has(id));
  }, [sortedCatalogs, activeFamilyPreset, selectedIds]);

  const effectiveBaseId = useMemo(() => {
    if (visibleCatalogIds.includes(baseCatalogId)) return baseCatalogId;
    if (maps.catalogMap.has(baseCatalogId)) return baseCatalogId;
    return visibleCatalogIds[0] || sortedCatalogs[0]?.id || '';
  }, [visibleCatalogIds, baseCatalogId, maps.catalogMap, sortedCatalogs]);

  const targetIds = useMemo(
    () => visibleCatalogIds.filter((id) => id !== effectiveBaseId),
    [visibleCatalogIds, effectiveBaseId],
  );

  const vsBaseMatrix = useMemo(() => {
    if (!effectiveBaseId) return null;
    return computeVsBaseMatrix(compIndex, effectiveBaseId, targetIds);
  }, [compIndex, effectiveBaseId, targetIds]);

  const visibleVsBaseRows = useMemo(() => {
    if (!vsBaseMatrix) return [];
    if (!hideZeroRows) return vsBaseMatrix.rows;
    return vsBaseMatrix.rows.filter(
      (r) => r.baseCount > 0 || r.cells.some((c) => c.sharedCount > 0),
    );
  }, [vsBaseMatrix, hideZeroRows]);

  const pairwiseCatalogIds = visibleCatalogIds;

  const pairwiseMatrix = useMemo(() => {
    if (mode !== 'pairwise' || pairwiseCatalogIds.length === 0) return [];
    return computePairwiseMatrix(compIndex, pairwiseCatalogIds, pairwiseSystem);
  }, [mode, compIndex, pairwiseCatalogIds, pairwiseSystem]);

  const breakdownItems = useMemo(() => {
    if (!breakdown) return [];
    return getSharedPartsBreakdown(
      compIndex,
      breakdown.catalogAId,
      breakdown.catalogBId,
      breakdown.systemFilter,
    );
  }, [compIndex, breakdown]);

  const filteredBreakdownItems = useMemo(() => {
    const q = breakdownQuery.trim();
    if (!q) return breakdownItems;
    const qCode = normalizePartCode(q);
    const qText = normalizeText(q);
    return breakdownItems.filter(
      (it) =>
        (qCode.length >= 2 && it.code.includes(qCode)) ||
        normalizeText(it.descEs).includes(qText) ||
        normalizeText(it.descEn).includes(qText),
    );
  }, [breakdownItems, breakdownQuery]);

  const handleApplyFamilyPreset = (family: string) => {
    setActiveFamilyPreset(family);
    if (family === 'ALL') {
      setSelectedIds(sortedCatalogs.map((c) => c.id));
      return;
    }
    const ids = sortedCatalogs
      .filter((c) => inferModelFamily(c) === family)
      .map((c) => c.id);
    setSelectedIds(ids);
    if (ids.length > 0 && !ids.includes(baseCatalogId)) {
      setBaseCatalogId(ids[0]);
    }
  };

  const handleToggleCatalog = (id: string) => {
    setActiveFamilyPreset('CUSTOM');
    setSelectedIds((prev) => {
      if (prev.includes(id)) {
        if (prev.length <= 2) return prev;
        return prev.filter((x) => x !== id);
      }
      return [...prev, id];
    });
  };

  const openBreakdown = (catalogAId: string, catalogBId: string, systemFilter: VehicleSystemId | 'ALL') => {
    setBreakdownQuery('');
    setBreakdown({catalogAId, catalogBId, systemFilter});
  };

  // Friendly empty state when fewer than 2 catalogs are loaded
  if (sortedCatalogs.length < 2) {
    const loaded = sortedCatalogs[0] || null;
    return (
      <div className="page-container">
        <div className="card cyan" style={{padding: '16px 18px'}}>
          <div style={{display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '6px'}}>
            <span className="badge b-cyan">Comparativa 2R</span>
            {loaded && (
              <span className="badge b-neutral tabular-nums">
                {loaded.name} · {loaded.plateCount} láminas
              </span>
            )}
          </div>
          <h1 className="sec-title" style={{fontSize: '22px', marginBottom: '6px'}}>
            {loaded
              ? 'Carga un segundo catálogo 2R para comparar piezas compartidas'
              : 'Carga al menos dos catálogos 2R para comparar'}
          </h1>
          <p style={{margin: onOpenSettings ? '0 0 12px 0' : 0, fontSize: '13.5px', color: 'var(--muted)', maxWidth: '720px'}}>
            Cuando agregues modelos o versiones 2R desde <strong>Ajustes → Importar desde Drive / JSON</strong>, aquí podrás cruzar automáticamente códigos compartidos entre familias y sistemas de motocicleta.
          </p>
          {onOpenSettings && (
            <button type="button" className="btn btn-pri btn-sm" onClick={onOpenSettings}>
              Ir a Ajustes e importar
            </button>
          )}
        </div>

        <div className="card" style={{padding: '14px 16px'}}>
          <div className="sec-head" style={{marginBottom: '10px'}}>
            <h2 className="sec-title">
              Clasificación de sistemas 2R lista ({VEHICLE_SYSTEMS.length} sistemas)
            </h2>
            {loaded && (
              <span className="tabular-nums" style={{fontSize: '12.5px', color: 'var(--muted)', fontWeight: 700}}>
                {index.parts.length.toLocaleString('es-MX')} piezas en {loaded.name}
              </span>
            )}
          </div>

          <div className="tbl-wrap">
            <table className="md-table" aria-label="Sistemas 2R configurados">
              <thead>
                <tr>
                  <th>Sistema</th>
                  <th>Descripción</th>
                  <th style={{textAlign: 'center'}}>Láminas</th>
                  <th style={{textAlign: 'center'}}>Piezas</th>
                </tr>
              </thead>
              <tbody>
                {singleCatalogSystemCounts.map((row) => (
                  <tr key={row.system.id}>
                    <td style={{fontWeight: 700, color: 'var(--text)', whiteSpace: 'nowrap'}}>
                      {row.system.label}
                    </td>
                    <td style={{fontSize: '12.5px', color: 'var(--muted)'}}>
                      {row.system.description}
                    </td>
                    <td className="mono tabular-nums" style={{textAlign: 'center', fontWeight: 700}}>
                      {row.plates}
                    </td>
                    <td className="mono tabular-nums" style={{textAlign: 'center', fontWeight: 700, color: 'var(--primary)'}}>
                      {row.parts}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  const baseCatalog = maps.catalogMap.get(effectiveBaseId) || null;
  const breakdownCatA = breakdown ? maps.catalogMap.get(breakdown.catalogAId) : null;
  const breakdownCatB = breakdown ? maps.catalogMap.get(breakdown.catalogBId) : null;

  return (
    <div className="page-container">
      {/* Cabecera compacta */}
      <div className="card" style={{padding: '14px 16px'}}>
        <div className="sec-head" style={{marginBottom: '10px', alignItems: 'center', flexWrap: 'wrap', gap: '10px'}}>
          <div style={{minWidth: 0, flex: '1 1 250px'}}>
            <h1 className="sec-title" style={{fontSize: '22px'}}>
              Comparativa de Sistemas y Compatibilidad 2R
            </h1>
            <p style={{margin: '2px 0 0 0', fontSize: '12.5px', color: 'var(--muted)'}}>
              Compara cuántas piezas normalizadas comparten tus modelos y versiones 2R por sistema. Toca cualquier celda para ver los códigos exactos.
            </p>
          </div>

          <div className="seg-tabs compare-mode-tabs" role="tablist" aria-label="Modo de matriz comparativa">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'vs_base'}
              className={`seg-tab${mode === 'vs_base' ? ' active' : ''}`}
              onClick={() => setMode('vs_base')}
            >
              Vs. modelo base
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'pairwise'}
              className={`seg-tab${mode === 'pairwise' ? ' active' : ''}`}
              onClick={() => setMode('pairwise')}
            >
              Por pares
            </button>
          </div>
        </div>

        {/* Filtros por familia de modelo y combustible opcional */}
        <div className="compare-presets-row">
          <div className="chip-scroll" style={{justifyContent: 'flex-start'}}>
            <button
              type="button"
              className={`chip${activeFamilyPreset === 'ALL' ? ' active' : ''}`}
              onClick={() => handleApplyFamilyPreset('ALL')}
            >
              Todos ({sortedCatalogs.length})
            </button>
            {families.map((fam) => (
              <button
                key={fam}
                type="button"
                className={`chip${activeFamilyPreset === fam ? ' active' : ''}`}
                onClick={() => handleApplyFamilyPreset(fam)}
              >
                {fam}
              </button>
            ))}
            {hasFuelVariants && (
              <>
                {([
                  {id: 'PET', label: 'PET'},
                  {id: 'CNG', label: 'CNG'},
                  {id: 'LPG_ONLY', label: 'Solo GLP'},
                ] as const).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    className={`chip${
                      f.id === 'LPG_ONLY'
                        ? fuel === f.id
                          ? ' active-red'
                          : ' chip-lpg-hint'
                        : fuel === f.id
                          ? ' active'
                          : ''
                    }`}
                    onClick={() => setFuel(fuel === f.id ? 'ALL' : f.id)}
                  >
                    {f.label}
                  </button>
                ))}
              </>
            )}
          </div>

          <button
            type="button"
            className="btn btn-sec btn-sm"
            aria-expanded={selectorOpen}
            onClick={() => setSelectorOpen((v) => !v)}
          >
            {selectorOpen
              ? 'Ocultar modelos'
              : `Elegir modelos (${visibleCatalogIds.length}/${sortedCatalogs.length})`}
          </button>
        </div>

        {/* Selector de modelo base / sistema */}
        <div className="compare-subbar">
          {mode === 'vs_base' ? (
            <div className="compare-select-group">
              <label htmlFor="compareBaseSelect" className="field-lbl" style={{marginBottom: 0, whiteSpace: 'nowrap'}}>
                Modelo base
              </label>
              <select
                id="compareBaseSelect"
                className="sel compare-select"
                value={effectiveBaseId}
                onChange={(e) => {
                  const id = e.target.value;
                  setBaseCatalogId(id);
                  if (!selectedIds.includes(id)) {
                    setSelectedIds((prev) => [id, ...prev]);
                  }
                }}
              >
                {sortedCatalogs.map((c) => (
                  <option key={c.id} value={c.id}>
                    {inferModelFamily(c)} · {c.name}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="compare-select-group">
              <label htmlFor="compareSystemSelect" className="field-lbl" style={{marginBottom: 0, whiteSpace: 'nowrap'}}>
                Sistema
              </label>
              <select
                id="compareSystemSelect"
                className="sel compare-select"
                value={pairwiseSystem}
                onChange={(e) => setPairwiseSystem(e.target.value as VehicleSystemId | 'ALL')}
              >
                <option value="ALL">Todos los sistemas (códigos únicos)</option>
                {VEHICLE_SYSTEMS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {mode === 'vs_base' && (
            <label className="compare-check-inline">
              <input
                type="checkbox"
                className="row-check"
                checked={hideZeroRows}
                onChange={(e) => setHideZeroRows(e.target.checked)}
              />
              <span>Ocultar sistemas sin piezas</span>
            </label>
          )}
        </div>

        {/* Selector desplegable de modelos */}
        {selectorOpen && (
          <div className="compare-unit-picker" aria-label="Selector de modelos para comparar">
            {sortedCatalogs.map((cat) => {
              const checked = selectedIds.includes(cat.id);
              const sm = SEGMENT_META[cat.segment];
              return (
                <label
                  key={cat.id}
                  className={`compare-unit-opt${checked ? ' is-checked' : ''}`}
                >
                  <input
                    type="checkbox"
                    className="row-check"
                    checked={checked}
                    onChange={() => handleToggleCatalog(cat.id)}
                  />
                  <span style={{color: sm.hex, fontWeight: 800, fontSize: '11px'}}>{inferModelFamily(cat)}</span>
                  <span className="compare-unit-name">{cat.name}</span>
                </label>
              );
            })}
          </div>
        )}
      </div>

      {/* Matriz: Vs. modelo base */}
      {mode === 'vs_base' && vsBaseMatrix && baseCatalog && (
        <>
          {targetIds.length === 0 ? (
            <div className="card amber">
              <div className="sec-title" style={{marginBottom: '4px'}}>Selecciona al menos otro modelo</div>
              <p style={{margin: 0, fontSize: '13px', color: 'var(--muted)'}}>
                Abre <strong>Elegir modelos</strong> o selecciona <strong>Todos</strong> para comparar frente a {baseCatalog.name}.
              </p>
            </div>
          ) : (
            <div className="card cyan" style={{padding: '12px 14px'}}>
              <div className="sec-head" style={{marginBottom: '8px'}}>
                <div style={{fontSize: '13px', fontWeight: 700, color: 'var(--text)'}}>
                  Base: <span style={{color: SEGMENT_META[baseCatalog.segment].hex}}>{inferModelFamily(baseCatalog)}</span> · {baseCatalog.name}{' '}
                  <span className="tabular-nums" style={{color: 'var(--muted)', fontWeight: 600}}>
                    ({vsBaseMatrix.baseTotalUnique.toLocaleString('es-MX')} códigos únicos)
                  </span>
                </div>
                <div className="compare-legend" aria-label="Leyenda de compatibilidad">
                  <span><i className="heat-dot heat-1" />1–17%</span>
                  <span><i className="heat-dot heat-2" />18–39%</span>
                  <span><i className="heat-dot heat-3" />40–64%</span>
                  <span><i className="heat-dot heat-4" />65%+</span>
                </div>
              </div>

              <div className="cmp-matrix-wrap">
                <table className="cmp-matrix-table" aria-label={`Matriz comparativa de sistemas frente a ${baseCatalog.name}`}>
                  <thead>
                    <tr>
                      <th className="matrix-sticky-col">Sistema principal</th>
                      <th className="matrix-base-col">
                        <span className="matrix-col-seg" style={{color: '#7DD3FC'}}>
                          BASE · {inferModelFamily(baseCatalog)}
                        </span>
                        <span className="matrix-col-title">{getShortCatalogLabel(baseCatalog)}</span>
                      </th>
                      {targetIds.map((tId) => {
                        const cat = maps.catalogMap.get(tId);
                        if (!cat) return null;
                        return (
                          <th key={tId} title={cat.name}>
                            <span className="matrix-col-seg" style={{color: '#93C5FD'}}>
                              {inferModelFamily(cat)}
                            </span>
                            <span className="matrix-col-title">{getShortCatalogLabel(cat)}</span>
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {visibleVsBaseRows.map((row) => (
                      <tr key={row.system.id} className={row.baseCount === 0 ? 'is-empty-sys' : undefined}>
                        <th scope="row" className="matrix-sticky-col matrix-sys-cell" title={row.system.description}>
                          <div className="matrix-sys-name">{row.system.label}</div>
                          <div className="matrix-sys-sub">{row.system.description}</div>
                        </th>
                        <td className="matrix-base-col tabular-nums">
                          <strong>{row.baseCount}</strong>
                        </td>
                        {row.cells.map((cell) => {
                          const tCat = maps.catalogMap.get(cell.catalogId);
                          const heat = getHeatLevel(cell.sharedCount, cell.pctOfBase);
                          return (
                            <td key={cell.catalogId} className="matrix-val-td">
                              <button
                                type="button"
                                className={`matrix-cell-btn heat-${heat}`}
                                disabled={cell.sharedCount === 0}
                                aria-label={
                                  cell.sharedCount > 0
                                    ? `Ver ${cell.sharedCount} piezas compartidas en ${row.system.label} entre ${baseCatalog.name} y ${tCat?.name || cell.catalogId}`
                                    : `Sin piezas compartidas en ${row.system.label} entre ${baseCatalog.name} y ${tCat?.name || cell.catalogId}`
                                }
                                onClick={() => openBreakdown(baseCatalog.id, cell.catalogId, row.system.id)}
                              >
                                <span className="matrix-cell-num tabular-nums">{cell.sharedCount}</span>
                                {cell.sharedCount > 0 && row.baseCount > 0 && (
                                  <span className="matrix-cell-pct tabular-nums">{cell.pctOfBase}%</span>
                                )}
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                    {visibleVsBaseRows.length === 0 && (
                      <tr>
                        <td colSpan={targetIds.length + 2} style={{textAlign: 'center', padding: '20px', color: 'var(--muted)'}}>
                          No hay sistemas con piezas para el filtro actual.
                        </td>
                      </tr>
                    )}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row" className="matrix-sticky-col">Total único (todos los sistemas)</th>
                      <td className="matrix-base-col tabular-nums">
                        <strong>{vsBaseMatrix.baseTotalUnique}</strong>
                      </td>
                      {targetIds.map((tId) => {
                        const tCat = maps.catalogMap.get(tId);
                        const shared = vsBaseMatrix.totalSharedByTarget[tId] || 0;
                        const pct = vsBaseMatrix.baseTotalUnique > 0
                          ? Math.round((shared / vsBaseMatrix.baseTotalUnique) * 100)
                          : 0;
                        return (
                          <td key={tId} className="matrix-val-td">
                            <button
                              type="button"
                              className={`matrix-cell-btn matrix-total-btn heat-${getHeatLevel(shared, pct)}`}
                              disabled={shared === 0}
                              aria-label={`Ver ${shared} códigos únicos compartidos en total entre ${baseCatalog.name} y ${tCat?.name || tId}`}
                              onClick={() => openBreakdown(baseCatalog.id, tId, 'ALL')}
                            >
                              <span className="matrix-cell-num tabular-nums">{shared}</span>
                              {shared > 0 && <span className="matrix-cell-pct tabular-nums">{pct}%</span>}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {/* Matriz: Por pares */}
      {mode === 'pairwise' && (
        <div className="card cyan" style={{padding: '12px 14px'}}>
          <div className="sec-head" style={{marginBottom: '8px'}}>
            <div style={{fontSize: '13px', fontWeight: 700, color: 'var(--text)'}}>
              Cruce por pares ·{' '}
              <span style={{color: 'var(--primary)'}}>
                {pairwiseSystem === 'ALL' ? 'Todos los sistemas' : VEHICLE_SYSTEM_MAP[pairwiseSystem].label}
              </span>
            </div>
            <div style={{fontSize: '11.5px', color: 'var(--muted)'}}>
              La diagonal muestra códigos únicos de cada modelo.
            </div>
          </div>

          {pairwiseCatalogIds.length < 2 ? (
            <div style={{padding: '14px', textAlign: 'center', fontSize: '13px', color: 'var(--muted)'}}>
              Selecciona al menos 2 modelos para visualizar el cruce por pares.
            </div>
          ) : (
            <div className="cmp-matrix-wrap">
              <table className="cmp-matrix-table" aria-label="Matriz de compatibilidad por pares">
                <thead>
                  <tr>
                    <th className="matrix-sticky-col">Modelo</th>
                    {pairwiseCatalogIds.map((colId) => {
                      const cat = maps.catalogMap.get(colId);
                      if (!cat) return null;
                      return (
                        <th key={colId} title={cat.name}>
                          <span className="matrix-col-seg" style={{color: '#93C5FD'}}>
                            {inferModelFamily(cat)}
                          </span>
                          <span className="matrix-col-title">{getShortCatalogLabel(cat)}</span>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {pairwiseMatrix.map((row, rIdx) => {
                    const rowCat = maps.catalogMap.get(pairwiseCatalogIds[rIdx]);
                    if (!rowCat) return null;
                    return (
                      <tr key={rowCat.id}>
                        <th scope="row" className="matrix-sticky-col matrix-sys-cell" title={rowCat.name}>
                          <div className="matrix-sys-name">{getShortCatalogLabel(rowCat)}</div>
                          <div className="matrix-sys-sub" style={{color: SEGMENT_META[rowCat.segment].hex, fontWeight: 700}}>
                            {inferModelFamily(rowCat)} · {row[rIdx]?.rowCount || 0} cód.
                          </div>
                        </th>
                        {row.map((cell) => {
                          const colCat = maps.catalogMap.get(cell.colCatalogId);
                          if (cell.isSelf) {
                            return (
                              <td key={cell.colCatalogId} className="matrix-val-td">
                                <div className="matrix-cell-self tabular-nums">{cell.sharedCount}</div>
                              </td>
                            );
                          }
                          const heat = getHeatLevel(cell.sharedCount, cell.pctOfRow);
                          return (
                            <td key={cell.colCatalogId} className="matrix-val-td">
                              <button
                                type="button"
                                className={`matrix-cell-btn heat-${heat}`}
                                disabled={cell.sharedCount === 0}
                                aria-label={`Ver ${cell.sharedCount} piezas compartidas entre ${rowCat.name} y ${colCat?.name || cell.colCatalogId}`}
                                onClick={() => openBreakdown(rowCat.id, cell.colCatalogId, pairwiseSystem)}
                              >
                                <span className="matrix-cell-num tabular-nums">{cell.sharedCount}</span>
                                {cell.sharedCount > 0 && (
                                  <span className="matrix-cell-pct tabular-nums">{cell.pctOfRow}%</span>
                                )}
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Desglose al tocar: hoja inferior en móvil / panel modal en escritorio */}
      {breakdown && breakdownCatA && breakdownCatB && (
        <div
          className="modal-backdrop compare-sheet-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Desglose de piezas compartidas"
          onClick={(e) => {
            if (e.target === e.currentTarget) setBreakdown(null);
          }}
        >
          <div className="compare-sheet-card">
            <div className="sheet-handle hide-wide" aria-hidden="true" />
            <div className="compare-sheet-head">
              <div style={{minWidth: 0}}>
                <div style={{display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '2px'}}>
                  <span className="badge b-info">
                    {breakdown.systemFilter === 'ALL'
                      ? 'Todos los sistemas'
                      : VEHICLE_SYSTEM_MAP[breakdown.systemFilter].label}
                  </span>
                  <span className="badge b-ok tabular-nums">
                    {breakdownItems.length} {breakdownItems.length === 1 ? 'pieza compartida' : 'piezas compartidas'}
                  </span>
                </div>
                <h2 className="head-font" style={{margin: 0, fontSize: '20px', fontWeight: 800, lineHeight: 1.15}}>
                  {getShortCatalogLabel(breakdownCatA)} ↔ {getShortCatalogLabel(breakdownCatB)}
                </h2>
                <div style={{fontSize: '12px', color: 'var(--muted)'}}>
                  {breakdownCatA.name} · {breakdownCatB.name}
                </div>
              </div>

              <button
                type="button"
                className="btn btn-sec btn-sm"
                aria-label="Cerrar desglose"
                onClick={() => setBreakdown(null)}
              >
                Cerrar
              </button>
            </div>

            <div style={{padding: '10px 14px', borderBottom: '1px solid var(--border)'}}>
              <input
                type="search"
                className="inp"
                style={{padding: '8px 12px', fontSize: '13.5px'}}
                aria-label="Filtrar piezas compartidas"
                placeholder="Filtrar por código o descripción..."
                value={breakdownQuery}
                onChange={(e) => setBreakdownQuery(e.target.value)}
              />
            </div>

            <div className="compare-sheet-body">
              {filteredBreakdownItems.length === 0 ? (
                <div style={{padding: '20px', textAlign: 'center', color: 'var(--muted)', fontSize: '13px'}}>
                  Ninguna pieza coincide con “{breakdownQuery}”.
                </div>
              ) : (
                filteredBreakdownItems.map((item) => (
                  <article key={item.groupKey} className={`breakdown-item${item.lpgOnly ? ' is-lpg' : ''}`}>
                    <div className="breakdown-item-top">
                      <div style={{display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minWidth: 0}}>
                        <span
                          className="mono"
                          style={{
                            fontSize: '15px',
                            fontWeight: 800,
                            color: item.lpgOnly ? 'var(--red-text)' : 'var(--text)',
                          }}
                        >
                          {item.code}
                        </span>
                        <CopyCodeButton code={item.code} onNotify={onNotify} size="xs" showLabel />
                        {item.lpgOnly && <span className="badge b-err">Solo GLP</span>}
                        {breakdown.systemFilter === 'ALL' && (
                          <span className="badge b-neutral">{VEHICLE_SYSTEM_MAP[item.systemId].shortLabel}</span>
                        )}
                      </div>
                      <button
                        type="button"
                        className="btn btn-sec btn-sm"
                        style={{minHeight: '30px', padding: '3px 8px', fontSize: '11.5px'}}
                        onClick={() => {
                          setBreakdown(null);
                          onSearchCode(item.code);
                        }}
                      >
                        Buscar global
                      </button>
                    </div>

                    <div style={{fontSize: '13.5px', fontWeight: 700, color: 'var(--text)', marginTop: '3px'}}>
                      {item.descEs}
                    </div>
                    <div style={{fontSize: '11.5px', color: 'var(--muted)'}}>
                      EN: {item.descEn}
                    </div>

                    <div className="breakdown-pair-grid">
                      <div className="breakdown-occ">
                        <div className="breakdown-occ-meta">
                          <span style={{color: SEGMENT_META[item.occA.catalog.segment].hex, fontWeight: 800}}>
                            {getShortCatalogLabel(item.occA.catalog)}
                          </span>
                          <span className="mono tabular-nums">
                            Lám. {item.occA.plate.plateNo}{item.occA.entry.figNo ? ` · #${item.occA.entry.figNo}` : ''}
                          </span>
                        </div>
                        <div className="breakdown-occ-foot">
                          <span className="mono tabular-nums" style={{fontSize: '11px', color: 'var(--muted)'}}>
                            {formatQtySummary(item.occA, hasFuelVariants)}
                          </span>
                          <button
                            type="button"
                            className="breakdown-link-btn"
                            onClick={() => {
                              setBreakdown(null);
                              onOpenOccurrence(item.occA, 'comparar');
                            }}
                          >
                            Ver lámina
                          </button>
                        </div>
                      </div>

                      <div className="breakdown-occ">
                        <div className="breakdown-occ-meta">
                          <span style={{color: SEGMENT_META[item.occB.catalog.segment].hex, fontWeight: 800}}>
                            {getShortCatalogLabel(item.occB.catalog)}
                          </span>
                          <span className="mono tabular-nums">
                            Lám. {item.occB.plate.plateNo}{item.occB.entry.figNo ? ` · #${item.occB.entry.figNo}` : ''}
                          </span>
                        </div>
                        <div className="breakdown-occ-foot">
                          <span className="mono tabular-nums" style={{fontSize: '11px', color: 'var(--muted)'}}>
                            {formatQtySummary(item.occB, hasFuelVariants)}
                          </span>
                          <button
                            type="button"
                            className="breakdown-link-btn"
                            onClick={() => {
                              setBreakdown(null);
                              onOpenOccurrence(item.occB, 'comparar');
                            }}
                          >
                            Ver lámina
                          </button>
                        </div>
                      </div>
                    </div>
                  </article>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
