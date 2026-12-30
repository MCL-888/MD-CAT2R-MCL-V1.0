import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
  inferMetaFromFilename,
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

