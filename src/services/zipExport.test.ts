import test from 'node:test';
import assert from 'node:assert/strict';
import {ZipArchiveWriter, crc32Bytes, sanitizeZipPath} from './zipExport';

test('sanitizeZipPath removes traversal segments and normalizes slashes', () => {
  assert.equal(sanitizeZipPath('./plates/../plates/cat_1/p001.webp'), 'plates/plates/cat_1/p001.webp');
  assert.equal(sanitizeZipPath('\\covers\\avenger.webp'), 'covers/avenger.webp');
  assert.equal(sanitizeZipPath('/catalog_index.json'), 'catalog_index.json');
});

test('crc32Bytes computes standard IEEE 802.3 CRC-32 checksum', () => {
  const bytes = new TextEncoder().encode('123456789');
  assert.equal(crc32Bytes(bytes), 0xcbf43926);
});

test('ZipArchiveWriter builds valid PKZIP STORE structure with UTF-8 filenames and deduplication', async () => {
  const writer = new ZipArchiveWriter(new Date('2026-12-29T18:30:00Z'));
  const added1 = writer.addText('catalog_index.json', '{"ok":true}');
  const addedDup = writer.addText('./catalog_index.json', '{"dup":true}');
  const added2 = await writer.addBlob(
    'plates/avenger/lámina_01.webp',
    new Blob([new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50])]),
  );

  assert.equal(added1, true);
  assert.equal(addedDup, false);
  assert.equal(added2, true);
  assert.equal(writer.entryCount, 2);

  const zipBlob = writer.finalize();
  const buf = new Uint8Array(await zipBlob.arrayBuffer());
  const dv = new DataView(buf.buffer);

  // Verify local file header signature PK\x03\x04
  assert.equal(dv.getUint32(0, true), 0x04034b50);
  // Compression method 0 (STORE) and UTF-8 flag 0x0800
  assert.equal(dv.getUint16(6, true), 0x0800);
  assert.equal(dv.getUint16(8, true), 0);

  // Verify end of central directory signature PK\x05\x06 at tail
  const eocdOffset = buf.length - 22;
  assert.equal(dv.getUint32(eocdOffset, true), 0x06054b50);
  assert.equal(dv.getUint16(eocdOffset + 10, true), 2);
});
