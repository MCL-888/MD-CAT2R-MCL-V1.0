import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLookupMaps,
  buildPartGroupForCode,
  countUnsupportedNon2RCatalogs,
  getDistinctModelFamilies,
  getPrimaryQty,
  inferModelFamily,
  mergeMasterIndexes,
  normalizePartCode,
  parseCodeFromQueryString,
  resolveCatalogAssetUrl,
  resolveIndexUrl,
  searchCatalogIndex,
  sortCatalogsByFamily,
  stripLeadingZeros,
  validateMasterIndex,
} from './searchLogic';
import type {MasterCatalogIndex} from '../types/catalog';

const SAMPLE_INDEX: MasterCatalogIndex = {
  schemaVersion: 1,
  generatedAt: '2026-12-28T00:00:00.000Z',
  catalogs: [
    {
      id: 'avenger_150_street_bsiv_2023_08',
      name: 'Avenger 150 Street BSIV',
      segment: '2R',
      modelFamily: 'Avenger',
      version: '150 Street BSIV',
      year: '2023',
      revision: '2023-08',
      plateCount: 2,
      partCount: 4,
      updatedAt: '2026-12-28',
    },
    {
      id: 'pulsar_150_ns_2024',
      name: 'Pulsar 150 NS',
      segment: '2R',
      modelFamily: 'Pulsar',
      version: '150 NS',
      year: '2024',
      revision: '2024-01',
      plateCount: 1,
      partCount: 1,
      updatedAt: '2026-12-28',
    },
  ],
  plates: [
    {
      id: 'avenger_150_street_bsiv_2023_08::p001',
      catalogId: 'avenger_150_street_bsiv_2023_08',
      plateNo: '1',
      titleEn: 'Cover Cylinder Head',
      titleEs: 'TAPA DE CABEZA DE CILINDRO (PUNTERÍAS)',
      imagePath: 'plates/avenger_150_street_bsiv_2023_08/plate_001.webp',
      width: 768,
      height: 962,
      pdfSpreadPages: [2],
    },
    {
      id: 'avenger_150_street_bsiv_2023_08::p017',
      catalogId: 'avenger_150_street_bsiv_2023_08',
      plateNo: '17',
      titleEn: 'Oil Pump',
      titleEs: "CARBURADOR (NOTA: REF. ORIG. 'OIL PUMP')",
      imagePath: 'plates/avenger_150_street_bsiv_2023_08/plate_017.webp',
      width: 768,
      height: 962,
      pdfSpreadPages: [27, 28],
    },
    {
      id: 'pulsar_150_ns_2024::p001',
      catalogId: 'pulsar_150_ns_2024',
      plateNo: '1',
      titleEn: 'Cylinder Head',
      titleEs: 'Cabeza de Cilindro',
      imagePath: 'plates/pulsar_150_ns_2024/plate_001.webp',
      width: 768,
      height: 962,
      pdfSpreadPages: [2],
    },
  ],
  parts: [
    {
      code: '01100342',
      catalogId: 'avenger_150_street_bsiv_2023_08',
      plateId: 'avenger_150_street_bsiv_2023_08::p001',
      figNo: '18',
      descEn: 'Bearing ball',
      descEs: 'Balero de bolas',
      qty: {std: '1'},
    },
    {
      code: '01100342',
      catalogId: 'pulsar_150_ns_2024',
      plateId: 'pulsar_150_ns_2024::p001',
      figNo: '4',
      descEn: 'Bearing ball',
      descEs: 'Balero de bolas',
      qty: {std: '2'},
    },
    {
      code: '36PD0062',
      catalogId: 'avenger_150_street_bsiv_2023_08',
      plateId: 'avenger_150_street_bsiv_2023_08::p001',
      figNo: '1',
      descEn: 'ASSLY A102 HEAD COVER + COVER',
      descEs: 'Conjunto tapa de cabeza de cilindro (A102)',
      qty: {std: '1'},
      notes: 'Ver pág. 105',
    },
    {
      code: 'PD581217',
      catalogId: 'avenger_150_street_bsiv_2023_08',
      plateId: 'avenger_150_street_bsiv_2023_08::p017',
      figNo: '1',
      descEn: 'ASSEMBLY CARBURETTOR A102_EVAP',
      descEs: 'Conjunto carburador A102_EVAP',
      qty: {std: '1'},
    },
    {
      code: 'DK101067',
      catalogId: 'avenger_150_street_bsiv_2023_08',
      plateId: 'avenger_150_street_bsiv_2023_08::p001',
      figNo: '13',
      descEn: 'Connecting rod',
      descEs: 'Biela',
      qty: {std: '1'},
    },
  ],
  replacements: [
    {
      catalogId: 'avenger_150_street_bsiv_2023_08',
      oldCode: '36PD0062',
      newCode: '36PD0099',
      description: 'HEAD COVER',
      date: '08.23',
      remarks: 'REF. ACT.',
    },
  ],
  kits: [
    {
      catalogId: 'avenger_150_street_bsiv_2023_08',
      kitCode: '36AA4032',
      kitDescription: 'Connecting rod kit',
      items: [{code: 'DK101067', description: 'Connecting rod', qty: '1'}],
    },
  ],
};

test('normalizePartCode, stripLeadingZeros and getPrimaryQty work cleanly', () => {
  assert.equal(normalizePartCode('36pd 00-62 '), '36PD0062');
  assert.equal(stripLeadingZeros('01100342'), '1100342');
  assert.equal(getPrimaryQty({std: '4'}), '4');
  assert.equal(getPrimaryQty({pet: '2'}), '2');
  assert.equal(getPrimaryQty({std: '-'}), '—');
});

test('searchCatalogIndex matches leading-zero codes and computes compatibility across 2R models', () => {
  const maps = buildLookupMaps(SAMPLE_INDEX);
  const {groups, totalMatches} = searchCatalogIndex(SAMPLE_INDEX, maps, '1100342');
  assert.equal(totalMatches, 1);
  assert.equal(groups[0].code, '01100342');
  assert.equal(groups[0].catalogCount, 2);
  assert.equal(groups[0].segmentCounts['2R'], 2);
});

test('searchCatalogIndex filters by modelFamily and onlyWithNotes', () => {
  const maps = buildLookupMaps(SAMPLE_INDEX);
  const onlyPulsar = searchCatalogIndex(SAMPLE_INDEX, maps, 'balero', {modelFamily: 'Pulsar'});
  assert.equal(onlyPulsar.totalMatches, 1);
  assert.equal(onlyPulsar.groups[0].catalogCount, 1);

  const withNotes = searchCatalogIndex(SAMPLE_INDEX, maps, '', {onlyWithNotes: true});
  assert.equal(withNotes.totalMatches, 1);
  assert.equal(withNotes.groups[0].code, '36PD0062');
  assert.equal(maps.notesCount, 1);
});

test('getDistinctModelFamilies and sortCatalogsByFamily organize 2R versions cleanly', () => {
  assert.deepEqual(getDistinctModelFamilies(SAMPLE_INDEX.catalogs), ['Avenger', 'Pulsar']);
  const sorted = sortCatalogsByFamily([...SAMPLE_INDEX.catalogs].reverse());
  assert.deepEqual(sorted.map((c) => c.modelFamily), ['Avenger', 'Pulsar']);
});

test('replacements and kits link accurately to searched parts', () => {
  const maps = buildLookupMaps(SAMPLE_INDEX);
  const cover = buildPartGroupForCode(SAMPLE_INDEX, maps, '36pd 0062');
  assert.ok(cover);
  assert.equal(cover.replacedBy.length, 1);
  assert.equal(cover.replacedBy[0].newCode, '36PD0099');

  const rod = buildPartGroupForCode(SAMPLE_INDEX, maps, 'dk101067');
  assert.ok(rod);
  assert.equal(rod.inKits.length, 1);
  assert.equal(rod.inKits[0].kitCode, '36AA4032');
});

test('URL helpers support Cloudflare Pages relative and R2 absolute URLs', () => {
  assert.equal(resolveIndexUrl('./catalog-data/'), './catalog-data/catalog_index.json');
  assert.equal(resolveIndexUrl('https://r2.md.mx/cats'), 'https://r2.md.mx/cats/catalog_index.json');
  assert.equal(
    resolveCatalogAssetUrl('https://r2.md.mx/cats', '/plates/a/p1.webp'),
    'https://r2.md.mx/cats/plates/a/p1.webp',
  );
  assert.equal(parseCodeFromQueryString('?q=PD581217'), 'PD581217');
});

test('validateMasterIndex accepts 2R catalogs and drops non-2R catalogs', () => {
  assert.throws(() => validateMasterIndex({foo: 'bar'}));
  const ok = validateMasterIndex(SAMPLE_INDEX);
  assert.equal(ok.catalogs.length, 2);
  assert.equal(ok.parts.length, 5);

  const mixed = {
    ...SAMPLE_INDEX,
    catalogs: [
      ...SAMPLE_INDEX.catalogs,
      {
        id: 'old_3r',
        name: 'Legacy 3R',
        segment: '3R',
        plateCount: 1,
        partCount: 1,
        updatedAt: '2026-12-19',
      },
    ],
    plates: [
      ...SAMPLE_INDEX.plates,
      {
        id: 'old_3r::p001',
        catalogId: 'old_3r',
        plateNo: '1',
        titleEn: 'Engine',
        titleEs: 'Motor',
        imagePath: 'plates/old_3r/plate_001.webp',
        width: 1280,
        height: 700,
        pdfSpreadPages: [1],
      },
    ],
    parts: [
      ...SAMPLE_INDEX.parts,
      {
        code: 'AA101010',
        catalogId: 'old_3r',
        plateId: 'old_3r::p001',
        figNo: '1',
        descEn: '3R part',
        descEs: 'Pieza 3R',
        qty: {pet: '1'},
      },
    ],
  };
  assert.equal(countUnsupportedNon2RCatalogs(mixed), 1);
  const filtered = validateMasterIndex(mixed);
  assert.equal(filtered.catalogs.length, 2);
  assert.equal(filtered.plates.length, 3);
  assert.equal(filtered.parts.length, 5);
});

test('mergeMasterIndexes adds new catalogs and replaces existing ones cleanly', () => {
  const incomingNew: MasterCatalogIndex = {
    schemaVersion: 1,
    generatedAt: '2026-12-28T01:00:00.000Z',
    catalogs: [
      {
        id: 'discover_125_2023',
        name: 'Discover 125',
        segment: '2R',
        modelFamily: 'Discover',
        plateCount: 1,
        partCount: 1,
        updatedAt: '2026-12-28',
      },
    ],
    plates: [
      {
        id: 'discover_125_2023::p001',
        catalogId: 'discover_125_2023',
        plateNo: '1',
        titleEn: 'Cylinder',
        titleEs: 'Cilindro',
        imagePath: 'plates/discover_125_2023/plate_001.webp',
        width: 768,
        height: 962,
        pdfSpreadPages: [2],
      },
    ],
    parts: [
      {
        code: 'JB101010',
        catalogId: 'discover_125_2023',
        plateId: 'discover_125_2023::p001',
        figNo: '1',
        descEn: 'Piston',
        descEs: 'Pistón',
        qty: {std: '1'},
      },
    ],
    replacements: [],
    kits: [],
  };

  const added = mergeMasterIndexes(SAMPLE_INDEX, incomingNew);
  assert.equal(added.addedCount, 1);
  assert.equal(added.updatedCount, 0);
  assert.equal(added.merged.catalogs.length, 3);
  assert.equal(added.merged.parts.length, 6);

  const updated = mergeMasterIndexes(added.merged, incomingNew);
  assert.equal(updated.addedCount, 0);
  assert.equal(updated.updatedCount, 1);
  assert.equal(updated.merged.catalogs.length, 3);
  assert.equal(updated.merged.parts.length, 6);
});

test('searchCatalogIndex surfaces kit-only and replacement-only codes', () => {
  const maps = buildLookupMaps(SAMPLE_INDEX);
  const byKit = searchCatalogIndex(SAMPLE_INDEX, maps, '36AA4032');
  assert.equal(byKit.totalMatches, 1);
  assert.equal(byKit.groups[0].code, '36AA4032');
  assert.ok(byKit.groups[0].asKit);
  assert.equal(byKit.groups[0].occurrences.length, 0);

  const byNewRep = searchCatalogIndex(SAMPLE_INDEX, maps, '36PD0099');
  assert.equal(byNewRep.totalMatches, 1);
  assert.equal(byNewRep.groups[0].code, '36PD0099');
  assert.equal(byNewRep.groups[0].replaces.length, 1);
});

test('searchCatalogIndex unifies leading-zero variants deterministically', () => {
  const mixedIndex: MasterCatalogIndex = {
    ...SAMPLE_INDEX,
    parts: [
      {
        code: '1100342',
        catalogId: 'avenger_150_street_bsiv_2023_08',
        plateId: 'avenger_150_street_bsiv_2023_08::p017',
        figNo: '12',
        descEn: 'Bearing ball',
        descEs: 'Balero de bolas',
        qty: {std: '1'},
      },
      {
        code: '01100342',
        catalogId: 'pulsar_150_ns_2024',
        plateId: 'pulsar_150_ns_2024::p001',
        figNo: '3',
        descEn: 'Bearing ball',
        descEs: 'Balero de bolas',
        qty: {std: '2'},
      },
      {
        code: '01100342',
        catalogId: 'avenger_150_street_bsiv_2023_08',
        plateId: 'avenger_150_street_bsiv_2023_08::p001',
        figNo: '5',
        descEn: 'Bearing ball',
        descEs: 'Balero de bolas',
        qty: {std: '1'},
      },
    ],
  };
  const maps = buildLookupMaps(mixedIndex);
  const all = searchCatalogIndex(mixedIndex, maps, '1100342');
  assert.equal(all.totalMatches, 1);
  assert.equal(all.groups[0].code, '01100342');
  assert.equal(all.groups[0].occurrences.length, 3);
  assert.equal(all.groups[0].catalogCount, 2);
  assert.deepEqual(
    all.groups[0].occurrences.map((o) => `${o.catalog.modelFamily}:${o.plate.plateNo}:${o.entry.figNo}`),
    ['Avenger:1:5', 'Avenger:17:12', 'Pulsar:1:3'],
  );
});

test('validateMasterIndex heals corrupted invisible catalog names, modelFamily, and empty plate titles', () => {
  const healed = validateMasterIndex({
    schemaVersion: 1,
    generatedAt: '2026-12-28T00:00:00Z',
    catalogs: [
      {
        id: 'discover_125_2019_08',
        name: '\u0001 (2019-08)',
        segment: '2R',
        modelFamily: '\u0001',
        revision: '2019-08',
        plateCount: 1,
        partCount: 0,
      },
    ],
    plates: [
      {
        id: 'discover_125_2019_08::p001',
        catalogId: 'discover_125_2019_08',
        plateNo: '1',
        titleEn: 'Crankcase',
        titleEs: '\u0002',
        imagePath: 'plates/discover_125_2019_08/plate_001.webp',
        width: 800,
        height: 600,
        pdfSpreadPages: [2],
      },
    ],
    parts: [],
  });
  assert.equal(healed.catalogs[0].modelFamily, 'Discover');
  assert.equal(healed.catalogs[0].name, 'Discover 125 (2019-08)');
  assert.equal(healed.plates[0].titleEs, 'Crankcase');
});

test('validateMasterIndex removes phantom description-only rows and recalculates partCount', () => {
  const healed = validateMasterIndex({
    schemaVersion: 1,
    generatedAt: '2026-12-29T00:00:00Z',
    catalogs: [
      {
        id: 'pulsar_180_2022',
        name: 'Pulsar 180 (2022)',
        segment: '2R',
        modelFamily: 'Pulsar',
        plateCount: 1,
        partCount: 4,
      },
    ],
    plates: [
      {
        id: 'pulsar_180_2022::p001',
        catalogId: 'pulsar_180_2022',
        plateNo: '1',
        titleEn: 'Cover Cylinder Head',
        titleEs: 'Cover Cylinder Head',
        imagePath: 'plates/pulsar_180_2022/plate_001.webp',
        width: 800,
        height: 600,
        pdfSpreadPages: [12],
      },
    ],
    parts: [
      {
        code: 'COVERCYLINDERHEAD',
        catalogId: 'pulsar_180_2022',
        plateId: 'pulsar_180_2022::p001',
        figNo: '',
        descEn: '',
        descEs: '',
        qty: {std: '1'},
      },
      {
        code: 'JZ511021',
        catalogId: 'pulsar_180_2022',
        plateId: 'pulsar_180_2022::p001',
        figNo: '1',
        descEn: '',
        descEs: 'Tapa cilindro cabeza',
        qty: {std: '1'},
        notes: 'Re-introduced',
      },
      {
        code: 'BOLTFLANGE',
        catalogId: 'pulsar_180_2022',
        plateId: 'pulsar_180_2022::p001',
        figNo: '',
        descEn: '',
        descEs: '',
        qty: {std: '1'},
      },
      {
        code: '59040038',
        catalogId: 'pulsar_180_2022',
        plateId: 'pulsar_180_2022::p001',
        figNo: '3',
        descEn: '',
        descEs: 'Tornillo con ceja',
        qty: {std: '1'},
      },
    ],
  });
  assert.equal(healed.parts.length, 2);
  assert.deepEqual(healed.parts.map((p) => p.code), ['JZ511021', '59040038']);
  assert.equal(healed.catalogs[0].partCount, 2);
});

test('inferModelFamily ignores boilerplate words and extracts known 2R motorcycle family', () => {
  assert.equal(
    inferModelFamily({
      id: 'catalogo_bajaj_boxer_bm_150_2022',
      name: 'Catálogo Bajaj Boxer BM 150 (2022)',
      modelFamily: 'Catálogo',
    }),
    'Boxer',
  );
  assert.equal(
    inferModelFamily({
      id: 'spare_parts_platina_100',
      name: 'Spare Parts Platina 100 ES',
      modelFamily: 'Bajaj',
    }),
    'Platina',
  );
});

test('resolveCatalogAssetUrl and resolveIndexUrl strip traversal segments and block unsafe schemes', () => {
  assert.equal(
    resolveCatalogAssetUrl('./catalog-data/', '../../etc/passwd'),
    './catalog-data/etc/passwd',
  );
  assert.equal(
    resolveCatalogAssetUrl('./catalog-data/', 'javascript:alert(1)'),
    './catalog-data/',
  );
  assert.equal(
    resolveCatalogAssetUrl('javascript:alert(1)', 'plates/a/p1.webp'),
    './catalog-data/plates/a/p1.webp',
  );
  assert.equal(resolveIndexUrl('javascript:alert(1)'), './catalog-data/catalog_index.json');
  assert.equal(resolveIndexUrl('//evil.example.com/index.json'), './catalog-data/catalog_index.json');
});
