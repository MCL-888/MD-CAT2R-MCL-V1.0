import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
  inferMetaFromFilename,
  isLikelyPartCode,
  parseMdSuitePdfStructure,
  slugify,
  unescapePdfStr,
} from './pdfCatalogParser';

test('slugify and inferMetaFromFilename parse 2R model family, version, year, and revision', () => {
  assert.equal(slugify('Avenger 150 Street BSIV · Edición'), 'avenger_150_street_bsiv_edicion');
  const meta = inferMetaFromFilename(
    'Avenger-150_Street_BSIV__2023_08__ES_047e0e70.pdf',
    'Avenger 150 Street BSIV',
  );
  assert.equal(meta.id, 'avenger_150_street_bsiv_2023_08');
  assert.equal(meta.modelFamily, 'Avenger');
  assert.equal(meta.version, '150 Street BSIV');
  assert.equal(meta.year, '2023');
  assert.equal(meta.revision, '2023-08');
  assert.equal(meta.name, 'Avenger 150 Street BSIV (2023-08)');
});

test('unescapePdfStr decodes Windows-1252 Spanish accents and PDF escapes accurately', () => {
  // \301 = Á, \323 = Ó in Windows-1252 octal
  assert.equal(unescapePdfStr('L\\301MINA 17 \\(CARBURACI\\323N\\)'), 'LÁMINA 17 (CARBURACIÓN)');
  assert.equal(unescapePdfStr('Empaque \\\\ junta'), 'Empaque \\ junta');
});

function buildSyntheticMdSuitePdf(): Uint8Array {
  const coverStream = zlib.deflateSync(Buffer.from('BT\n/F1 20 Tf\n[(Pulsar 150 Neon)] TJ\nET\n', 'latin1'));
  const platePage2Text = [
    'BT',
    '1 0 0 1 430 562 Tm\n(L\\301MINA 1) Tj',
    '1 0 0 1 480 564 Tm\n(Crankcase RH) Tj',
    '1 0 0 1 495 548 Tm\n(C\\301RTER DERECHO) Tj',
    '1 0 0 1 430 480 Tm\n(1) Tj',
    '1 0 0 1 460 480 Tm\n(PD501022) Tj',
    '1 0 0 1 525 486 Tm\n(ENGINE ASSY) Tj',
    '1 0 0 1 525 474 Tm\n(Conjunto motor) Tj',
    '1 0 0 1 720 480 Tm\n(1) Tj',
    '1 0 0 1 755 480 Tm\n(Ver p\\341g. 99) Tj',
    '1 0 0 1 430 440 Tm\n(2) Tj',
    '1 0 0 1 460 440 Tm\n(DH101896) Tj',
    '1 0 0 1 525 446 Tm\n(Gasket Crankcase) Tj',
    '1 0 0 1 525 434 Tm\n(Empaque c\\341rter) Tj',
    '1 0 0 1 720 440 Tm\n(2) Tj',
    'ET',
    '/I1 Do',
  ].join('\n');
  const platePage3Text = [
    'BT',
    '1 0 0 1 430 562 Tm\n(L\\301MINA 1) Tj',
    '1 0 0 1 480 564 Tm\n(Crankcase RH) Tj',
    '1 0 0 1 495 548 Tm\n(C\\301RTER DERECHO) Tj',
    '1 0 0 1 430 480 Tm\n(3) Tj',
    '1 0 0 1 460 480 Tm\n(39167404) Tj',
    '1 0 0 1 525 486 Tm\n(BOLT M6) Tj',
    '1 0 0 1 525 474 Tm\n(Tornillo M6) Tj',
    '1 0 0 1 720 480 Tm\n(4) Tj',
    'ET',
    '/I1 Do',
  ].join('\n');

  const p2Stream = zlib.deflateSync(Buffer.from(platePage2Text, 'latin1'));
  const p3Stream = zlib.deflateSync(Buffer.from(platePage3Text, 'latin1'));
  const fakeJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(320, 0x42), Buffer.from([0xff, 0xd9])]);

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')];
  const pushObj = (id: number, body: Buffer | string) => {
    chunks.push(Buffer.from(`${id} 0 obj\n`, 'latin1'));
    chunks.push(typeof body === 'string' ? Buffer.from(body, 'latin1') : body);
    chunks.push(Buffer.from('\nendobj\n', 'latin1'));
  };
  const makeStreamObj = (dict: string, data: Buffer) =>
    Buffer.concat([
      Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`, 'latin1'),
      data,
      Buffer.from('\nendstream', 'latin1'),
    ]);

  pushObj(1, '<< /Type /Pages /Kids [2 0 R 3 0 R 4 0 R] /Count 3 >>');
  pushObj(2, '<< /Type /Page /Parent 1 0 R /Contents 5 0 R >>');
  pushObj(3, '<< /Type /Page /Parent 1 0 R /Resources << /XObject << /I1 8 0 R >> >> /Contents 6 0 R >>');
  pushObj(4, '<< /Type /Page /Parent 1 0 R /Contents 7 0 R >>');
  pushObj(5, makeStreamObj('/Filter /FlateDecode', coverStream));
  pushObj(6, makeStreamObj('/Filter /FlateDecode', p2Stream));
  pushObj(7, makeStreamObj('/Filter /FlateDecode', p3Stream));
  pushObj(8, makeStreamObj('/Type /XObject /Subtype /Image /Filter /DCTDecode', fakeJpeg));
  chunks.push(Buffer.from('%%EOF\n', 'latin1'));

  return new Uint8Array(Buffer.concat(chunks));
}

test('parseMdSuitePdfStructure decompresses FlateDecode streams, merges split plates, and extracts JPEGs', async () => {
  const bytes = buildSyntheticMdSuitePdf();
  const parsed = await parseMdSuitePdfStructure(bytes, 'Pulsar-150_Neon__2024_05__ES.pdf');

  assert.equal(parsed.meta.id, 'pulsar_150_neon_2024_05');
  assert.equal(parsed.meta.modelFamily, 'Pulsar');
  assert.equal(parsed.meta.version, '150 Neon');
  assert.equal(parsed.meta.year, '2024');
  assert.equal(parsed.meta.revision, '2024-05');
  assert.equal(parsed.plates.length, 1);
  assert.equal(parsed.partCount, 3);

  const p1 = parsed.plates[0];
  assert.equal(p1.plateNo, '1');
  assert.equal(p1.titleEs, 'CÁRTER DERECHO');
  assert.deepEqual(p1.pdfSpreadPages, [2, 3]);
  assert.ok(p1.rawImageBytes && p1.rawImageBytes.byteLength > 200);
  assert.equal(p1.rawImageBytes[0], 0xff);
  assert.equal(p1.rawImageBytes[1], 0xd8);
  assert.equal(p1.rows[0].code, 'PD501022');
  assert.equal(p1.rows[0].notes, 'Ver pág. 99');
  assert.equal(p1.rows[1].descEs, 'Empaque cárter');
  assert.equal(p1.rows[2].code, '39167404');
  assert.equal(p1.rows[2].qty, '4');
});

test('parseMdSuitePdfStructure handles indirect /Length N 0 R references and nested /Pages trees', async () => {
  const coverStream = zlib.deflateSync(Buffer.from('BT /F1 20 Tf [(Avenger 220)] TJ ET', 'latin1'));
  const plateStream = zlib.deflateSync(
    Buffer.from(
      [
        'BT',
        '1 0 0 1 430 562 Tm (L\\301MINA 1) Tj',
        '1 0 0 1 480 564 Tm (Cylinder Head) Tj',
        '1 0 0 1 495 548 Tm (CABEZA) Tj',
        '1 0 0 1 430 480 Tm (1) Tj',
        '1 0 0 1 460 480 Tm (DH101680) Tj',
        '1 0 0 1 525 486 Tm (GASKET HEAD) Tj',
        '1 0 0 1 525 474 Tm (Empaque cabeza) Tj',
        '1 0 0 1 720 480 Tm (1) Tj',
        'ET',
      ].join('\n'),
      'latin1',
    ),
  );
  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')];
  const pushObj = (id: number, body: Buffer | string) => {
    chunks.push(Buffer.from(`${id} 0 obj\n`, 'latin1'));
    chunks.push(typeof body === 'string' ? Buffer.from(body, 'latin1') : body);
    chunks.push(Buffer.from('\nendobj\n', 'latin1'));
  };
  const makeIndirectStream = (lenObjId: number, data: Buffer) =>
    Buffer.concat([
      Buffer.from(`<< /Filter /FlateDecode /Length ${lenObjId} 0 R >>\nstream\n`, 'latin1'),
      data,
      Buffer.from('\nendstream', 'latin1'),
    ]);

  // Nested /Pages tree: 1 -> 2 -> [3, 4]
  pushObj(1, '<< /Type /Pages /Kids [2 0 R] /Count 2 >>');
  pushObj(2, '<< /Type /Pages /Parent 1 0 R /Kids [3 0 R 4 0 R] /Count 2 >>');
  pushObj(3, '<< /Type /Page /Parent 2 0 R /Contents 5 0 R >>');
  pushObj(4, '<< /Type /Page /Parent 2 0 R /Contents 6 0 R >>');
  pushObj(5, makeIndirectStream(99, coverStream));
  pushObj(6, makeIndirectStream(100, plateStream));
  pushObj(99, String(coverStream.length));
  pushObj(100, String(plateStream.length));
  chunks.push(Buffer.from('%%EOF\n', 'latin1'));

  const parsed = await parseMdSuitePdfStructure(
    new Uint8Array(Buffer.concat(chunks)),
    'Avenger 220 (2016 11 16)_ES.pdf',
  );
  assert.equal(parsed.meta.modelFamily, 'Avenger');
  assert.equal(parsed.meta.version, '220');
  assert.equal(parsed.plates.length, 1);
  assert.equal(parsed.partCount, 1);
  assert.equal(parsed.plates[0].rows[0].code, 'DH101680');
});

test('parseMdSuitePdfStructure unpacks PDF 1.5+ /ObjStm compressed page objects and TJ text arrays', async () => {
  const coverStream = zlib.deflateSync(Buffer.from('BT /F1 20 Tf [(Avenger 220)] TJ ET', 'latin1'));
  const plateStream = zlib.deflateSync(
    Buffer.from(
      [
        'BT',
        '1 0 0 1 430 562 Tm [(L\\301MINA ) -10 (1)] TJ',
        '1 0 0 1 480 564 Tm [(Front Fork)] TJ',
        '1 0 0 1 495 548 Tm [(HORQUILLA DELANTERA)] TJ',
        '1 0 0 1 430 480 Tm [(1)] TJ',
        '1 0 0 1 460 480 Tm [(PD121007)] TJ',
        '1 0 0 1 525 486 Tm [(FORK FRONT)] TJ',
        '1 0 0 1 525 474 Tm [(Horquilla del.)] TJ',
        '1 0 0 1 720 480 Tm [(1)] TJ',
        'ET',
      ].join('\n'),
      'latin1',
    ),
  );

  // Pack objects 1 (/Pages), 2 (/Page 1), and 3 (/Page 2) inside an /ObjStm
  const obj1Body = '<< /Type /Pages /Kids [2 0 R 3 0 R] /Count 2 >> ';
  const obj2Body = '<< /Type /Page /Parent 1 0 R /Contents 10 0 R >> ';
  const obj3Body = '<< /Type /Page /Parent 1 0 R /Contents 11 0 R >> ';
  const header = `1 0 2 ${obj1Body.length} 3 ${obj1Body.length + obj2Body.length}\n`;
  const objStmPlain = Buffer.from(header + obj1Body + obj2Body + obj3Body, 'latin1');
  const objStmDeflated = zlib.deflateSync(objStmPlain);

  const chunks: Buffer[] = [Buffer.from('%PDF-1.5\n', 'latin1')];
  const pushObj = (id: number, body: Buffer | string) => {
    chunks.push(Buffer.from(`${id} 0 obj\n`, 'latin1'));
    chunks.push(typeof body === 'string' ? Buffer.from(body, 'latin1') : body);
    chunks.push(Buffer.from('\nendobj\n', 'latin1'));
  };
  const makeStream = (dict: string, data: Buffer) =>
    Buffer.concat([
      Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`, 'latin1'),
      data,
      Buffer.from('\nendstream', 'latin1'),
    ]);

  pushObj(
    5,
    makeStream(`/Type /ObjStm /N 3 /First ${header.length} /Filter /FlateDecode`, objStmDeflated),
  );
  pushObj(10, makeStream('/Filter /FlateDecode', coverStream));
  pushObj(11, makeStream('/Filter /FlateDecode', plateStream));
  chunks.push(Buffer.from('%%EOF\n', 'latin1'));

  const parsed = await parseMdSuitePdfStructure(
    new Uint8Array(Buffer.concat(chunks)),
    'Avenger 220 (2016 11 16)_ES.pdf',
  );
  assert.equal(parsed.meta.modelFamily, 'Avenger');
  assert.equal(parsed.plates.length, 1);
  assert.equal(parsed.plates[0].titleEs, 'HORQUILLA DELANTERA');
  assert.equal(parsed.plates[0].rows[0].code, 'PD121007');
});

test('parseMdSuitePdfStructure rejects garbage cover titles, extracts /Im1 JPEG, captures shifted titles, and drops non-image streams', async () => {
  // Control-char / boilerplate cover strings should fall back cleanly to filename
  const badMeta = inferMetaFromFilename('Boxer-BM-150-UG_2019_08_ES.pdf', '\u0001 \u0002');
  assert.equal(badMeta.modelFamily, 'Boxer');
  assert.equal(badMeta.name, 'Boxer BM 150 UG 2019 08');

  const coverStream = zlib.deflateSync(Buffer.from('BT /F1 18 Tf [(\\001)] TJ (ES) Tj (MD SUITE MCL) Tj ET', 'latin1'));
  const plateStream = zlib.deflateSync(
    Buffer.from(
      [
        'BT',
        '1 0 0 1 395 562 Tm (L\\301MINA 2) Tj',
        '1 0 0 1 405 562 Tm (Rear Wheel) Tj',
        '1 0 0 1 405 534 Tm (RUEDA TRASERA) Tj',
        '1 0 0 1 430 480 Tm (1) Tj',
        '1 0 0 1 460 480 Tm (30151034) Tj',
        '1 0 0 1 525 486 Tm (DRUM REAR) Tj',
        '1 0 0 1 525 474 Tm (Tambor trasero) Tj',
        '1 0 0 1 720 480 Tm (1) Tj',
        'ET',
        '/Im1 Do',
      ].join('\n'),
      'latin1',
    ),
  );
  const badStreamPlate = zlib.deflateSync(
    Buffer.from(
      [
        'BT',
        '1 0 0 1 395 562 Tm (L\\301MINA 3) Tj',
        '1 0 0 1 405 534 Tm (FRENO) Tj',
        '1 0 0 1 430 480 Tm (1) Tj',
        '1 0 0 1 460 480 Tm (30151099) Tj',
        '1 0 0 1 525 486 Tm (SHOE) Tj',
        '1 0 0 1 720 480 Tm (2) Tj',
        'ET',
        '/Raw1 Do',
      ].join('\n'),
      'latin1',
    ),
  );

  const fakeJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(320, 0x33), Buffer.from([0xff, 0xd9])]);
  const rawGarbage = Buffer.alloc(320, 0x77);

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')];
  const pushObj = (id: number, body: Buffer | string) => {
    chunks.push(Buffer.from(`${id} 0 obj\n`, 'latin1'));
    chunks.push(typeof body === 'string' ? Buffer.from(body, 'latin1') : body);
    chunks.push(Buffer.from('\nendobj\n', 'latin1'));
  };
  const makeStream = (dict: string, data: Buffer) =>
    Buffer.concat([
      Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`, 'latin1'),
      data,
      Buffer.from('\nendstream', 'latin1'),
    ]);

  pushObj(1, '<< /Type /Pages /Kids [2 0 R 3 0 R 4 0 R] /Count 3 >>');
  pushObj(2, '<< /Type /Page /Parent 1 0 R /Contents 5 0 R >>');
  pushObj(
    3,
    '<< /Type /Page /Parent 1 0 R /Resources << /XObject << /Im1 8 0 R >> /Font << /F1 10 0 R >> >> /Contents 6 0 R >>',
  );
  pushObj(
    4,
    '<< /Type /Page /Parent 1 0 R /Resources << /XObject << /Raw1 9 0 R >> >> /Contents 7 0 R >>',
  );
  pushObj(5, makeStream('/Filter /FlateDecode', coverStream));
  pushObj(6, makeStream('/Filter /FlateDecode', plateStream));
  pushObj(7, makeStream('/Filter /FlateDecode', badStreamPlate));
  pushObj(8, makeStream('/Type /XObject /Subtype /Image /Filter /DCTDecode', fakeJpeg));
  pushObj(9, makeStream('/Type /XObject /Subtype /Image /Filter /FlateDecode', rawGarbage));
  chunks.push(Buffer.from('%%EOF\n', 'latin1'));

  const parsed = await parseMdSuitePdfStructure(
    new Uint8Array(Buffer.concat(chunks)),
    'Boxer-BM-150-UG_2019_08_ES.pdf',
  );
  assert.equal(parsed.meta.modelFamily, 'Boxer');
  assert.equal(parsed.plates.length, 2);
  assert.equal(parsed.plates[0].titleEs, 'RUEDA TRASERA');
  assert.ok(parsed.plates[0].rawImageBytes && parsed.plates[0].rawImageBytes[0] === 0xff);
  assert.equal(parsed.plates[1].rawImageBytes, null);
});

test('parseMdSuitePdfStructure prevents shifted English descriptions from creating phantom part rows', async () => {
  assert.equal(isLikelyPartCode('JZ511021'), true);
  assert.equal(isLikelyPartCode('59040038'), true);
  assert.equal(isLikelyPartCode('36PD0062'), true);
  assert.equal(isLikelyPartCode('COVER CYLINDER HEAD'), false);
  assert.equal(isLikelyPartCode('BOLT FLANGE'), false);
  assert.equal(isLikelyPartCode('GASKETHEADCOVER'), false);

  const coverStream = zlib.deflateSync(Buffer.from('BT /F1 20 Tf [(Pulsar 180)] TJ ET', 'latin1'));
  // Simulate shifted English descriptions at x=508 (inside [450, 515)) above real codes
  const plateStream = zlib.deflateSync(
    Buffer.from(
      [
        'BT',
        '1 0 0 1 430 562 Tm (L\\301MINA 1) Tj',
        '1 0 0 1 480 564 Tm (Cover Cylinder Head) Tj',
        '1 0 0 1 480 515 Tm (TAPA DE CABEZA) Tj',
        '1 0 0 1 508 486 Tm (COVER CYLINDER HEAD) Tj',
        '1 0 0 1 430 480 Tm (1) Tj',
        '1 0 0 1 460 480 Tm (JZ511021) Tj',
        '1 0 0 1 516 474 Tm (Tapa cilindro cabeza) Tj',
        '1 0 0 1 720 480 Tm (1) Tj',
        '1 0 0 1 755 480 Tm (Re-introduced) Tj',
        '1 0 0 1 508 446 Tm (BOLT FLANGE) Tj',
        '1 0 0 1 430 440 Tm (3) Tj',
        '1 0 0 1 460 440 Tm (59040038) Tj',
        '1 0 0 1 516 434 Tm (Tornillo con ceja) Tj',
        '1 0 0 1 720 440 Tm (1) Tj',
        '1 0 0 1 508 406 Tm (GASKET HEAD COVER) Tj',
        '1 0 0 1 430 400 Tm (4) Tj',
        '1 0 0 1 460 400 Tm (JD511010) Tj',
        '1 0 0 1 516 394 Tm (Empaque cabeza tapa) Tj',
        '1 0 0 1 720 400 Tm (1) Tj',
        'ET',
      ].join('\n'),
      'latin1',
    ),
  );

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')];
  const pushObj = (id: number, body: Buffer | string) => {
    chunks.push(Buffer.from(`${id} 0 obj\n`, 'latin1'));
    chunks.push(typeof body === 'string' ? Buffer.from(body, 'latin1') : body);
    chunks.push(Buffer.from('\nendobj\n', 'latin1'));
  };
  const makeStream = (dict: string, data: Buffer) =>
    Buffer.concat([
      Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`, 'latin1'),
      data,
      Buffer.from('\nendstream', 'latin1'),
    ]);

  pushObj(1, '<< /Type /Pages /Kids [2 0 R 3 0 R] /Count 2 >>');
  pushObj(2, '<< /Type /Page /Parent 1 0 R /Contents 5 0 R >>');
  pushObj(3, '<< /Type /Page /Parent 1 0 R /Contents 6 0 R >>');
  pushObj(5, makeStream('/Filter /FlateDecode', coverStream));
  pushObj(6, makeStream('/Filter /FlateDecode', plateStream));
  chunks.push(Buffer.from('%%EOF\n', 'latin1'));

  const parsed = await parseMdSuitePdfStructure(
    new Uint8Array(Buffer.concat(chunks)),
    'Pulsar_180_2022_ES.pdf',
  );
  assert.equal(parsed.plates.length, 1);
  assert.equal(parsed.plates[0].titleEs, 'TAPA DE CABEZA');
  assert.equal(parsed.plates[0].rows.length, 3);
  assert.equal(parsed.plates[0].rows[0].code, 'JZ511021');
  assert.equal(parsed.plates[0].rows[0].descEn, 'COVER CYLINDER HEAD');
  assert.equal(parsed.plates[0].rows[0].descEs, 'Tapa cilindro cabeza');
  assert.equal(parsed.plates[0].rows[0].notes, 'Re-introduced');
  assert.equal(parsed.plates[0].rows[1].code, '59040038');
  assert.equal(parsed.plates[0].rows[1].descEn, 'BOLT FLANGE');
  assert.equal(parsed.plates[0].rows[2].code, 'JD511010');
  assert.equal(parsed.plates[0].rows[2].descEn, 'GASKET HEAD COVER');
});

test('parseMdSuitePdfStructure extracts raw FlateDecode RGB image inside a Form XObject on 2nd spread page', async () => {
  const coverStream = zlib.deflateSync(Buffer.from('BT /F1 20 Tf [(Dominar 400)] TJ ET', 'latin1'));
  // First spread page has NO image; second spread page wraps a 40x40 RGB PNG-predicted image inside a /Subtype /Form
  const p2Text = zlib.deflateSync(
    Buffer.from(
      [
        'BT',
        '1 0 0 1 430 562 Tm (L\\301MINA 1) Tj',
        '1 0 0 1 480 564 Tm (Cylinder Head) Tj',
        '1 0 0 1 430 480 Tm (1) Tj',
        '1 0 0 1 460 480 Tm (JF511001) Tj',
        '1 0 0 1 525 486 Tm (HEAD) Tj',
        '1 0 0 1 525 474 Tm (Cabeza) Tj',
        '1 0 0 1 720 480 Tm (1) Tj',
        'ET',
      ].join('\n'),
      'latin1',
    ),
  );
  const p3Text = zlib.deflateSync(
    Buffer.from(
      [
        'BT',
        '1 0 0 1 430 562 Tm (L\\301MINA 1) Tj',
        '1 0 0 1 480 564 Tm (Cylinder Head) Tj',
        '1 0 0 1 430 480 Tm (2) Tj',
        '1 0 0 1 460 480 Tm (JF511002) Tj',
        '1 0 0 1 525 486 Tm (BOLT) Tj',
        '1 0 0 1 525 474 Tm (Tornillo) Tj',
        '1 0 0 1 720 480 Tm (2) Tj',
        'ET',
        '/Fm1 Do',
      ].join('\n'),
      'latin1',
    ),
  );

  const W = 40;
  const H = 40;
  const stride = W * 3 + 1;
  const predicted = Buffer.alloc(H * stride, 0);
  // Row 0 filter=0 (None), solid dark blue RGB(10, 30, 60); rows 1..H-1 filter=2 (Up)
  for (let x = 0; x < W; x++) {
    predicted[1 + x * 3] = 10;
    predicted[1 + x * 3 + 1] = 30;
    predicted[1 + x * 3 + 2] = 60;
  }
  for (let y = 1; y < H; y++) {
    predicted[y * stride] = 2;
  }
  const flatePixels = zlib.deflateSync(predicted);
  const formContent = Buffer.from('/ImInner Do\n', 'latin1');

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')];
  const pushObj = (id: number, body: Buffer | string) => {
    chunks.push(Buffer.from(`${id} 0 obj\n`, 'latin1'));
    chunks.push(typeof body === 'string' ? Buffer.from(body, 'latin1') : body);
    chunks.push(Buffer.from('\nendobj\n', 'latin1'));
  };
  const makeStream = (dict: string, data: Buffer) =>
    Buffer.concat([
      Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`, 'latin1'),
      data,
      Buffer.from('\nendstream', 'latin1'),
    ]);

  pushObj(1, '<< /Type /Pages /Kids [2 0 R 3 0 R 4 0 R] /Count 3 >>');
  pushObj(2, '<< /Type /Page /Parent 1 0 R /Contents 5 0 R >>');
  pushObj(3, '<< /Type /Page /Parent 1 0 R /Contents 6 0 R >>');
  pushObj(4, '<< /Type /Page /Parent 1 0 R /Resources << /XObject << /Fm1 8 0 R >> >> /Contents 7 0 R >>');
  pushObj(5, makeStream('/Filter /FlateDecode', coverStream));
  pushObj(6, makeStream('/Filter /FlateDecode', p2Text));
  pushObj(7, makeStream('/Filter /FlateDecode', p3Text));
  pushObj(
    8,
    Buffer.concat([
      Buffer.from(
        `<< /Type /XObject /Subtype /Form /Resources << /XObject << /ImInner 9 0 R >> >> /Length ${formContent.length} >>\nstream\n`,
        'latin1',
      ),
      formContent,
      Buffer.from('\nendstream', 'latin1'),
    ]),
  );
  pushObj(
    9,
    makeStream(
      `/Type /XObject /Subtype /Image /Width ${W} /Height ${H} /BitsPerComponent 8 /ColorSpace /DeviceRGB /Filter /FlateDecode /DecodeParms << /Predictor 12 /Colors 3 /Columns ${W} >>`,
      flatePixels,
    ),
  );
  chunks.push(Buffer.from('%%EOF\n', 'latin1'));

  const parsed = await parseMdSuitePdfStructure(
    new Uint8Array(Buffer.concat(chunks)),
    'Dominar_400_2023_ES.pdf',
  );
  assert.equal(parsed.plates.length, 1);
  assert.deepEqual(parsed.plates[0].pdfSpreadPages, [2, 3]);
  assert.equal(parsed.plates[0].rawImageBytes, null);
  assert.ok(parsed.plates[0].rawFlateImage);
  assert.equal(parsed.plates[0].rawFlateImage.width, W);
  assert.equal(parsed.plates[0].rawFlateImage.height, H);
  assert.equal(parsed.plates[0].rawFlateImage.channels, 3);
  // Verify PNG Up predictor reconstructed bottom row pixel accurately
  const lastPixelOff = ((H - 1) * W + (W - 1)) * 3;
  assert.equal(parsed.plates[0].rawFlateImage.pixels[lastPixelOff], 10);
  assert.equal(parsed.plates[0].rawFlateImage.pixels[lastPixelOff + 1], 30);
  assert.equal(parsed.plates[0].rawFlateImage.pixels[lastPixelOff + 2], 60);
});

test('inferMetaFromFilename picks the real motorcycle from cover description or catalog filename', () => {
  // Generic cover header falls back cleanly to the filename description
  const fromFile = inferMetaFromFilename(
    'Catalogo_BAJAJ_Discover_125_ST__2022_05__ES.pdf',
    'SPARE PARTS CATALOGUE',
  );
  assert.equal(fromFile.modelFamily, 'Discover');
  assert.equal(fromFile.version, '125 ST');
  assert.equal(fromFile.revision, '2022-05');
  assert.equal(fromFile.name, 'Discover 125 ST 2022 05');

  // Generic filename uses the cover motorcycle description + cover revision date
  const fromCover = inferMetaFromFilename(
    'DOC_0042.pdf',
    'BAJAJ AUTO LTD. - Avenger 220 Cruise',
    'August 2023',
  );
  assert.equal(fromCover.modelFamily, 'Avenger');
  assert.equal(fromCover.version, '220 Cruise');
  assert.equal(fromCover.year, '2023');
  assert.equal(fromCover.revision, '2023-08');
  assert.equal(fromCover.name, 'Avenger 220 Cruise (2023-08)');

  // More descriptive filename variant beats shorter cover title for same family
  const richerFile = inferMetaFromFilename(
    'Pulsar_NS_200_BS6_ABS_2024_03_ES.pdf',
    'Pulsar 200',
  );
  assert.equal(richerFile.modelFamily, 'Pulsar');
  assert.equal(richerFile.version, 'NS 200 BS6 ABS');
});

test('extractCoverTitle skips boilerplate headers and picks the motorcycle title by font size and model match', async () => {
  const coverStream = zlib.deflateSync(
    Buffer.from(
      [
        'BT',
        '/F1 14 Tf (BAJAJ AUTO LTD.) Tj',
        '/F1 18 Tf (SPARE PARTS CATALOGUE) Tj',
        '/F1 10 Tf (All Rights Reserved) Tj',
        '/F2 30 Tf [(Pulsar ) -5 (NS 200 BS6)] TJ',
        '/F1 12 Tf (August 2023) Tj',
        'ET',
      ].join('\n'),
      'latin1',
    ),
  );
  const plateStream = zlib.deflateSync(
    Buffer.from(
      [
        'BT',
        '1 0 0 1 430 562 Tm (L\\301MINA 1) Tj',
        '1 0 0 1 480 564 Tm (Cylinder Head) Tj',
        '1 0 0 1 430 480 Tm (1) Tj',
        '1 0 0 1 460 480 Tm (JL511001) Tj',
        '1 0 0 1 525 486 Tm (HEAD) Tj',
        '1 0 0 1 525 474 Tm (Cabeza) Tj',
        '1 0 0 1 720 480 Tm (1) Tj',
        'ET',
      ].join('\n'),
      'latin1',
    ),
  );

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')];
  const pushObj = (id: number, body: Buffer | string) => {
    chunks.push(Buffer.from(`${id} 0 obj\n`, 'latin1'));
    chunks.push(typeof body === 'string' ? Buffer.from(body, 'latin1') : body);
    chunks.push(Buffer.from('\nendobj\n', 'latin1'));
  };
  const makeStream = (dict: string, data: Buffer) =>
    Buffer.concat([
      Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`, 'latin1'),
      data,
      Buffer.from('\nendstream', 'latin1'),
    ]);

  pushObj(1, '<< /Type /Pages /Kids [2 0 R 3 0 R] /Count 2 >>');
  pushObj(2, '<< /Type /Page /Parent 1 0 R /Contents 5 0 R >>');
  pushObj(3, '<< /Type /Page /Parent 1 0 R /Contents 6 0 R >>');
  pushObj(5, makeStream('/Filter /FlateDecode', coverStream));
  pushObj(6, makeStream('/Filter /FlateDecode', plateStream));
  chunks.push(Buffer.from('%%EOF\n', 'latin1'));

  const parsed = await parseMdSuitePdfStructure(
    new Uint8Array(Buffer.concat(chunks)),
    'catalogo_sin_nombre.pdf',
  );
  assert.equal(parsed.meta.modelFamily, 'Pulsar');
  assert.equal(parsed.meta.version, 'NS 200 BS6');
  assert.equal(parsed.meta.revision, '2023-08');
  assert.equal(parsed.meta.name, 'Pulsar NS 200 BS6 (2023-08)');
});

