/**
 * Zero-dependency PKZIP STORE (method 0) writer optimized for already-compressed
 * media (WebP/JPEG/PNG). Keeps memory usage bounded by appending Blobs directly
 * as BlobParts and hashing large Blobs in 1 MB chunks.
 */

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

const TEXT_ENCODER = new TextEncoder();
const CHUNK_SIZE = 1024 * 1024; // 1 MB CRC chunk
const MAX_UINT32 = 0xffffffff;
const MAX_ENTRIES = 0xffff;

export function crc32Update(crc: number, bytes: Uint8Array): number {
  let c = crc ^ 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function crc32Bytes(bytes: Uint8Array): number {
  return crc32Update(0, bytes);
}

export async function crc32Blob(blob: Blob): Promise<number> {
  if (blob.size <= CHUNK_SIZE) {
    return crc32Bytes(new Uint8Array(await blob.arrayBuffer()));
  }
  let crc = 0;
  for (let offset = 0; offset < blob.size; offset += CHUNK_SIZE) {
    const slice = blob.slice(offset, Math.min(offset + CHUNK_SIZE, blob.size));
    const chunk = new Uint8Array(await slice.arrayBuffer());
    crc = crc32Update(crc, chunk);
  }
  return crc >>> 0;
}

export function sanitizeZipPath(rawPath: string): string {
  return String(rawPath || '')
    .replace(/\\/g, '/')
    .replace(/^\.?\//, '')
    .split('/')
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .join('/');
}

function toDosDateTime(date: Date): {dosTime: number; dosDate: number} {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  return {dosTime, dosDate};
}

interface CentralEntry {
  nameBytes: Uint8Array;
  crc: number;
  size: number;
  offset: number;
  dosTime: number;
  dosDate: number;
}

export class ZipArchiveWriter {
  private parts: BlobPart[] = [];
  private centralEntries: CentralEntry[] = [];
  private seenPaths = new Set<string>();
  private currentOffset = 0;
  private totalUncompressedBytes = 0;
  private readonly dosTime: number;
  private readonly dosDate: number;

  constructor(modifiedAt: Date = new Date()) {
    const ts = toDosDateTime(modifiedAt);
    this.dosTime = ts.dosTime;
    this.dosDate = ts.dosDate;
  }

  get entryCount(): number {
    return this.centralEntries.length;
  }

  get bytesWritten(): number {
    return this.currentOffset;
  }

  get uncompressedBytes(): number {
    return this.totalUncompressedBytes;
  }

  hasEntry(rawPath: string): boolean {
    const clean = sanitizeZipPath(rawPath);
    return this.seenPaths.has(clean);
  }

  addBytes(rawPath: string, data: Uint8Array): boolean {
    const clean = sanitizeZipPath(rawPath);
    if (!clean || this.seenPaths.has(clean)) return false;
    this.assertFits(data.byteLength);

    const nameBytes = TEXT_ENCODER.encode(clean);
    const crc = crc32Bytes(data);
    this.pushEntry(clean, nameBytes, crc, data.byteLength, new Uint8Array(data));
    return true;
  }

  addText(rawPath: string, text: string): boolean {
    return this.addBytes(rawPath, TEXT_ENCODER.encode(text));
  }

  async addBlob(rawPath: string, blob: Blob): Promise<boolean> {
    const clean = sanitizeZipPath(rawPath);
    if (!clean || this.seenPaths.has(clean)) return false;
    this.assertFits(blob.size);

    const nameBytes = TEXT_ENCODER.encode(clean);
    const crc = await crc32Blob(blob);
    this.pushEntry(clean, nameBytes, crc, blob.size, blob);
    return true;
  }

  private assertFits(additionalBytes: number): void {
    if (this.centralEntries.length >= MAX_ENTRIES) {
      throw new Error('El paquete supera el límite máximo de 65,535 archivos en un solo ZIP.');
    }
    if (this.currentOffset + additionalBytes + 1024 > MAX_UINT32) {
      throw new Error('El paquete supera el límite de 4 GB para un solo archivo ZIP.');
    }
  }

  private pushEntry(
    cleanPath: string,
    nameBytes: Uint8Array,
    crc: number,
    size: number,
    payload: Blob | Uint8Array<ArrayBuffer>,
  ): void {
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // Local file header signature
    lv.setUint16(4, 20, true); // Version needed to extract (2.0)
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // Compression method 0 = STORE
    lv.setUint16(10, this.dosTime, true);
    lv.setUint16(12, this.dosDate, true);
    lv.setUint32(14, crc >>> 0, true);
    lv.setUint32(18, size >>> 0, true);
    lv.setUint32(22, size >>> 0, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true); // Extra field length
    localHeader.set(nameBytes, 30);

    const offset = this.currentOffset;
    this.parts.push(localHeader, payload);
    this.currentOffset += localHeader.byteLength + size;
    this.totalUncompressedBytes += size;
    this.seenPaths.add(cleanPath);

    this.centralEntries.push({
      nameBytes,
      crc,
      size,
      offset,
      dosTime: this.dosTime,
      dosDate: this.dosDate,
    });
  }

  finalize(): Blob {
    const cdSize = this.centralEntries.reduce((sum, e) => sum + 46 + e.nameBytes.length, 0);
    const cdBytes = new Uint8Array(cdSize);
    const cdView = new DataView(cdBytes.buffer);

    let pos = 0;
    for (const e of this.centralEntries) {
      cdView.setUint32(pos, 0x02014b50, true); // Central directory signature
      cdView.setUint16(pos + 4, 20, true); // Version made by
      cdView.setUint16(pos + 6, 20, true); // Version needed
      cdView.setUint16(pos + 8, 0x0800, true); // UTF-8 filename flag
      cdView.setUint16(pos + 10, 0, true); // STORE
      cdView.setUint16(pos + 12, e.dosTime, true);
      cdView.setUint16(pos + 14, e.dosDate, true);
      cdView.setUint32(pos + 16, e.crc >>> 0, true);
      cdView.setUint32(pos + 20, e.size >>> 0, true);
      cdView.setUint32(pos + 24, e.size >>> 0, true);
      cdView.setUint16(pos + 28, e.nameBytes.length, true);
      cdView.setUint16(pos + 30, 0, true); // Extra field length
      cdView.setUint16(pos + 32, 0, true); // Comment length
      cdView.setUint16(pos + 34, 0, true); // Disk number start
      cdView.setUint16(pos + 36, 0, true); // Internal attributes
      cdView.setUint32(pos + 38, 0, true); // External attributes
      cdView.setUint32(pos + 42, e.offset >>> 0, true);
      cdBytes.set(e.nameBytes, pos + 46);
      pos += 46 + e.nameBytes.length;
    }

    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true); // End of central directory signature
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, this.centralEntries.length, true);
    ev.setUint16(10, this.centralEntries.length, true);
    ev.setUint32(12, cdSize >>> 0, true);
    ev.setUint32(16, this.currentOffset >>> 0, true);
    ev.setUint16(20, 0, true);

    return new Blob([...this.parts, cdBytes, eocd], {type: 'application/zip'});
  }
}
