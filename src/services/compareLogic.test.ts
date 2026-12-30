import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildComparisonIndex,
  classifyPlateSystem,
  computePairwiseMatrix,
  computeVsBaseMatrix,
  getSharedPartsBreakdown,
  getShortCatalogLabel,
  VEHICLE_SYSTEMS,
} from './compareLogic';
import {buildLookupMaps} from './searchLogic';
import type {MasterCatalogIndex} from '../types/catalog';

const CMP_SAMPLE: MasterCatalogIndex = {
  schemaVersion: 1,
  generatedAt: '2026-12-28T00:00:00.000Z',
  catalogs: [
    {
      id: 'avenger_150',
      name: 'Avenger 150 Street BSIV',
      segment: '2R',
      modelFamily: 'Avenger',
      version: '150 Street BSIV',
      plateCount: 2,
      partCount: 3,
      updatedAt: '2026-12-28',
    },
    {
      id: 'avenger_220',
      name: 'Avenger 220 Cruise',
      segment: '2R',
      modelFamily: 'Avenger',
      version: '220 Cruise',
      plateCount: 2,
      partCount: 3,
      updatedAt: '2026-12-28',
    },
    {
      id: 'pulsar_150',
      name: 'Pulsar 150 NS',
      segment: '2R',
      modelFamily: 'Pulsar',
      version: '150 NS',
      plateCount: 1,
      partCount: 1,
      updatedAt: '2026-12-28',
    },
  ],
  plates: [
    {id: 'a150::p1', catalogId: 'avenger_150', plateNo: '1', titleEn: 'Cover Cylinder Head', titleEs: 'TAPA DE CABEZA DE CILINDRO', imagePath: 'p1.webp', width: 100, height: 100, pdfSpreadPages: [2]},
    {id: 'a150::p17', catalogId: 'avenger_150', plateNo: '17', titleEn: 'Oil Pump', titleEs: "CARBURADOR (NOTA: REF. ORIG. 'OIL PUMP')", imagePath: 'p17.webp', width: 100, height: 100, pdfSpreadPages: [27]},
    {id: 'a220::p1', catalogId: 'avenger_220', plateNo: '1', titleEn: 'Cylinder Head', titleEs: 'Cabeza de Cilindro', imagePath: 'ap1.webp', width: 100, height: 100, pdfSpreadPages: [2]},
    {id: 'a220::p36', catalogId: 'avenger_220', plateNo: '36', titleEn: 'Front Brake-Caliper & Disc', titleEs: 'FRENO DELANTERO — CÁLIPER Y DISCO', imagePath: 'ap36.webp', width: 100, height: 100, pdfSpreadPages: [57]},
    {id: 'p150::p1', catalogId: 'pulsar_150', plateNo: '1', titleEn: 'Cover Cylinder Head', titleEs: 'Tapa de Cabeza', imagePath: 'pp1.webp', width: 100, height: 100, pdfSpreadPages: [2]},
  ],
  parts: [
    {code: '01100342', catalogId: 'avenger_150', plateId: 'a150::p1', figNo: '1', descEn: 'Bearing', descEs: 'Balero', qty: {std: '1'}},
    {code: '39167404', catalogId: 'avenger_150', plateId: 'a150::p1', figNo: '2', descEn: 'Bolt', descEs: 'Tornillo', qty: {std: '2'}},
    {code: 'PD581217', catalogId: 'avenger_150', plateId: 'a150::p17', figNo: '1', descEn: 'Carburettor', descEs: 'Carburador', qty: {std: '1'}},
    {code: '1100342', catalogId: 'avenger_220', plateId: 'a220::p1', figNo: '5', descEn: 'Bearing', descEs: 'Balero', qty: {std: '1'}},
    {code: '39167404', catalogId: 'avenger_220', plateId: 'a220::p1', figNo: '6', descEn: 'Bolt', descEs: 'Tornillo', qty: {std: '2'}},
    {code: 'JW131807', catalogId: 'avenger_220', plateId: 'a220::p36', figNo: '7', descEn: 'Brake pad set', descEs: 'Balata juego', qty: {std: '1'}},
    {code: '01100342', catalogId: 'pulsar_150', plateId: 'p150::p1', figNo: '9', descEn: 'Bearing', descEs: 'Balero', qty: {std: '1'}},
  ],
  replacements: [],
  kits: [],
};

test('classifyPlateSystem prioritizes titleEs over erroneous upstream EN titles', () => {
  // Avenger 150 Street BSIV real PDF quirk: EN says "Oil Pump" for carburetor & SAI plates
  assert.equal(
    classifyPlateSystem({titleEs: "CARBURADOR (NOTA: REF. ORIG. 'OIL PUMP')", titleEn: 'Oil Pump'}),
    'combustible_aire',
  );
  assert.equal(
    classifyPlateSystem({titleEs: 'SISTEMA SAI — INYECCIÓN DE AIRE SECUNDARIO', titleEn: 'Oil Pump'}),
    'combustible_aire',
  );
  assert.equal(classifyPlateSystem({titleEs: 'BOMBA DE ACEITE', titleEn: 'Oil Pump'}), 'motor_valvulas');
  assert.equal(classifyPlateSystem({titleEs: 'FRENO DELANTERO — CÁLIPER Y DISCO', titleEn: 'Front Brake'}), 'frenos');
  assert.equal(classifyPlateSystem({titleEs: 'MOFLE / SILENCIADOR', titleEn: 'Silencer Assembly'}), 'escape');
  assert.equal(classifyPlateSystem({titleEs: 'LLANTA, CÁMARA Y RIN', titleEn: 'Tyre, Tube & Wheel Rim'}), 'ruedas_llantas');
  assert.equal(classifyPlateSystem({titleEs: 'BARRAS / SUSPENSIÓN DELANTERA', titleEn: 'Front Fork'}), 'suspension_direccion');
  assert.equal(classifyPlateSystem({titleEs: 'FARO DELANTERO COMPLETO', titleEn: 'Head Lamp Assembly'}), 'electrico_iluminacion');
  assert.equal(classifyPlateSystem({titleEs: 'PARTES PINTADAS Y CALCOMANÍAS', titleEn: 'Painted Parts & Decals'}), 'carroceria_plasticos');
  assert.equal(classifyPlateSystem({titleEs: 'HORQUILLA TRASERA (TIJERA)', titleEn: 'Swing Arm'}), 'chasis_soportes');
  assert.equal(classifyPlateSystem({titleEs: 'KIT DE HERRAMIENTA Y PARABRISAS', titleEn: 'Tool Kit'}), 'herramientas_accesorios');
  assert.equal(VEHICLE_SYSTEMS.length, 11);
});

test('computeVsBaseMatrix normalizes leading zeros across 2R motorcycle systems', () => {
  const maps = buildLookupMaps(CMP_SAMPLE);
  const compIdx = buildComparisonIndex(CMP_SAMPLE, maps, 'ALL');
  const matrix = computeVsBaseMatrix(compIdx, 'avenger_150', ['avenger_220', 'pulsar_150']);

  const motorRow = matrix.rows.find((r) => r.system.id === 'motor_valvulas')!;
  assert.equal(motorRow.baseCount, 2);
  assert.equal(motorRow.cells[0].sharedCount, 2);
  assert.equal(motorRow.cells[0].pctOfBase, 100);
  assert.equal(motorRow.cells[1].sharedCount, 1);
  assert.equal(motorRow.cells[1].pctOfBase, 50);

  const fuelRow = matrix.rows.find((r) => r.system.id === 'combustible_aire')!;
  assert.equal(fuelRow.baseCount, 1);
  assert.equal(fuelRow.cells[0].sharedCount, 0);

  assert.equal(matrix.baseTotalUnique, 3);
  assert.equal(matrix.totalSharedByTarget.avenger_220, 2);
  assert.equal(matrix.totalSharedByTarget.pulsar_150, 1);
});

test('computePairwiseMatrix is symmetric and breakdown exposes canonical codes and plates', () => {
  const maps = buildLookupMaps(CMP_SAMPLE);
  const compIdx = buildComparisonIndex(CMP_SAMPLE, maps, 'ALL');
  const pair = computePairwiseMatrix(compIdx, ['avenger_150', 'avenger_220', 'pulsar_150'], 'ALL');

  assert.equal(pair[0][1].sharedCount, 2);
  assert.equal(pair[1][0].sharedCount, 2);
  assert.equal(pair[0][2].sharedCount, 1);
  assert.equal(pair[1][2].sharedCount, 1);

  const breakdown = getSharedPartsBreakdown(compIdx, 'avenger_150', 'avenger_220', 'motor_valvulas');
  assert.equal(breakdown.length, 2);
  assert.equal(breakdown[0].code, '01100342');
  assert.equal(breakdown[0].occA.plate.plateNo, '1');
  assert.equal(breakdown[0].occB.plate.plateNo, '1');
});

test('getShortCatalogLabel composes concise model family + version label', () => {
  const label = getShortCatalogLabel(CMP_SAMPLE.catalogs[0]);
  assert.ok(label.includes('Avenger'));
  assert.ok(label.length <= 18);
});
