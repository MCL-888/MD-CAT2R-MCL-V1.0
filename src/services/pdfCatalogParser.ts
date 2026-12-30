import type {CatalogMeta, MasterCatalogIndex, PartEntry, PlateInfo} from '../types/catalog';

const WIN1252_DECODER = new TextDecoder('windows-1252', {fatal: false});

export interface InferredCatalogMeta {
  id: string;
  name: string;
  displayTitle: string;
  modelFamily: string;
  version: string;
  year: string;
  revision: string;
}

export interface ParsedPlateRow {
  figNo: string;
  code: string;
  descEn: string;
  descEs: string;
  qty: string;
  notes: string;
}

export interface ParsedPdfPlate {
  plateId: string;
  plateNo: string;
  titleEn: string;
  titleEs: string;
  imageRelPath: string;
  pdfSpreadPages: number[];
  rawImageBytes: Uint8Array | null;
  rows: ParsedPlateRow[];
}

export interface ParsedPdfCatalogStructure {
  meta: InferredCatalogMeta;
  plates: ParsedPdfPlate[];
  partCount: number;
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[áàäâ]/g, 'a')
    .replace(/[éèëê]/g, 'e')
    .replace(/[íìïî]/g, 'i')
    .replace(/[óòöô]/g, 'o')
    .replace(/[úùüû]/g, 'u')
    .replace(/ñ/g, 'n')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
}

function cleanPdfText(raw: string): string {
  return String(raw || '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isUsableCatalogTitle(raw: string): boolean {
  const cleaned = cleanPdfText(raw);
  if (!/[a-zA-Z0-9áéíóúÁÉÍÓÚñÑ]{2,}/.test(cleaned)) return false;
  const upper = cleaned.toUpperCase();
  if (
    upper === 'MD SUITE MCL' ||
    upper === 'ES' ||
    upper === '2R' ||
    upper === 'REFACCIONES MD' ||
    upper === 'REFACCIONES 2R' ||
    /^CAT[AÁ]LOGO(\s+DE\s+REFACCIONES)?$/i.test(cleaned) ||
    /^L[AÁ]MINA\b/i.test(cleaned) ||
    /^P[AÁ]G(?:INA)?\b/i.test(cleaned)
  ) {
    return false;
  }
  return true;
}

export function inferMetaFromFilename(fileName: string, coverTitle: string): InferredCatalogMeta {
  const stem = fileName.replace(/\.pdf$/i, '');
  let stemClean = stem.replace(/_[0-9a-f]{8}$/i, '');
  stemClean = stemClean.replace(/_+ES$/i, '');

  let year = '';
  let revision = '';
  const mYm = stemClean.match(/(?:__|\(|_|\s)(20\d{2})[_ -](\d{2})\)?/);
  if (mYm) {
    year = mYm[1];
    revision = `${mYm[1]}-${mYm[2]}`;
  } else {
    const mY = stemClean.match(/(?:__|\(|_|\s)(20\d{2})\)?/);
    if (mY) {
      year = mY[1];
      revision = mY[1];
    }
  }

  let display = cleanPdfText(coverTitle);
  if (!isUsableCatalogTitle(display)) {
    display = cleanPdfText(
      stemClean
        .replace(/__+/g, ' ')
        .replace(/[_-]+/g, ' '),
    );
  }
  if (!/[a-zA-Z0-9áéíóúÁÉÍÓÚñÑ]{2,}/.test(display)) {
    display = 'Catálogo 2R';
  }

  const words = display.split(/\s+/).filter(Boolean);
  const modelFamily =
    words.find((w) => /[a-zA-Z0-9áéíóúÁÉÍÓÚñÑ]{2,}/.test(w)) || words[0] || 'Otros';
  const version = words.slice(1).join(' ').trim();

  const baseId = slugify(display);
  const id = revision
    ? `${baseId}_${slugify(revision)}`
    : baseId || slugify(stemClean) || `catalogo_${Date.now()}`;

  const name =
    revision && !display.includes(revision) && !display.includes(year)
      ? `${display} (${revision})`
      : display;

  return {
    id,
    name,
    displayTitle: display,
    modelFamily,
    version,
    year,
    revision: revision || year,
  };
}

/**
 * Lossless 1-byte -> 1-code-unit conversion so regexes can scan binary PDF content safely.
 */
function bytesToLatin1(bytes: Uint8Array, start = 0, end = bytes.length): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = start; i < end; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, end));
    parts.push(String.fromCharCode.apply(null, slice as unknown as number[]));
  }
  return parts.join('');
}

function latin1ToBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    out[i] = str.charCodeAt(i) & 0xff;
  }
  return out;
}

export function unescapePdfStr(raw: string): string {
  const out: number[] = [];
  let i = 0;
  const n = raw.length;
  while (i < n) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < n) {
      const nxt = raw[i + 1];
      if (nxt >= '0' && nxt <= '7') {
        let j = i + 1;
        while (j < n && j < i + 4 && raw[j] >= '0' && raw[j] <= '7') {
          j += 1;
        }
        out.push(parseInt(raw.slice(i + 1, j), 8) & 0xff);
        i = j;
        continue;
      }
      if (nxt === 'n') out.push(10);
      else if (nxt === 'r') out.push(13);
      else if (nxt === 't') out.push(9);
      else if (nxt === 'b') out.push(8);
      else if (nxt === 'f') out.push(12);
      else if (nxt === '\r' || nxt === '\n') {
        i += 2;
        continue;
      } else {
        out.push(nxt.charCodeAt(0) & 0xff);
      }
      i += 2;
    } else {
      out.push(ch.charCodeAt(0) & 0xff);
      i += 1;
    }
  }
  return WIN1252_DECODER.decode(new Uint8Array(out)).trim();
}

interface PdfObjectEntry {
  bodyStart: number;
  bodyEnd: number;
}

function parsePdfObjects(data: Uint8Array, latin1: string): Map<number, PdfObjectEntry> {
  const objs = new Map<number, PdfObjectEntry>();
  const re = /(\d+)\s+\d+\s+obj\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(latin1)) !== null) {
    const oid = parseInt(m[1], 10);
    const bodyStart = re.lastIndex;
    const endIdx = latin1.indexOf('endobj', bodyStart);
    if (endIdx === -1) break;
    objs.set(oid, {bodyStart, bodyEnd: endIdx});
    re.lastIndex = endIdx + 6;
  }
  // Guard unused lint warning on data while keeping signature explicit
  void data;
  return objs;
}

async function inflateZlib(raw: Uint8Array, timeoutMs = 12000): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Este navegador no soporta DecompressionStream para procesar PDFs.');
  }
  const ds = new DecompressionStream('deflate');
  const writer = ds.writable.getWriter();
  // Create a clean ArrayBuffer copy to satisfy strict BufferSource typing
  const copy = new Uint8Array(raw.byteLength);
  copy.set(raw);
  const writePromise = writer.write(copy).then(() => writer.close());
  // Prevent unhandledRejection if the readable side errors before write finishes
  writePromise.catch(() => {});

  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      try {
        void reader.cancel('timeout');
      } catch {
        // ignore
      }
      reject(new Error('Tiempo agotado al descomprimir stream PDF.'));
    }, timeoutMs);
  });

  const readAll = async (): Promise<void> => {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
    await writePromise;
  };

  try {
    await Promise.race([readAll(), timeoutPromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function getObjectStream(
  data: Uint8Array,
  latin1: string,
  objs: Map<number, PdfObjectEntry>,
  oid: number,
): Promise<{header: string; bytes: Uint8Array}> {
  const entry = objs.get(oid);
  if (!entry) return {header: '', bytes: new Uint8Array(0)};
  const headSlice = latin1.slice(entry.bodyStart, entry.bodyEnd);
  const streamMatch = /(?:^|[\s>\]/])stream(?:\r\n|\n|\r)/.exec(headSlice);
  if (!streamMatch) {
    return {header: headSlice, bytes: new Uint8Array(0)};
  }
  const streamTokenIdx = entry.bodyStart + streamMatch.index + streamMatch[0].indexOf('stream');
  const header = latin1.slice(entry.bodyStart, streamTokenIdx);
  let dataStart = streamTokenIdx + 6;
  if (data[dataStart] === 13 && data[dataStart + 1] === 10) dataStart += 2;
  else if (data[dataStart] === 10 || data[dataStart] === 13) dataStart += 1;

  // Prefer direct numeric /Length N — explicitly IGNORE indirect references like "/Length 9 0 R"
  let dataEnd = -1;
  const lengthMatch = header.match(/\/Length\s+(\d+)\b(?!\s+\d+\s+R)/);
  if (lengthMatch) {
    const declaredLen = parseInt(lengthMatch[1], 10);
    const candidateEnd = dataStart + declaredLen;
    if (declaredLen >= 0 && candidateEnd <= entry.bodyEnd) {
      dataEnd = candidateEnd;
    }
  }

  if (dataEnd === -1) {
    dataEnd = latin1.lastIndexOf('endstream', entry.bodyEnd);
    if (dataEnd === -1 || dataEnd < dataStart) {
      dataEnd = entry.bodyEnd;
    } else {
      // Strip single trailing EOL before endstream
      if (dataEnd > dataStart && data[dataEnd - 1] === 10) dataEnd -= 1;
      if (dataEnd > dataStart && data[dataEnd - 1] === 13) dataEnd -= 1;
    }
  }

  const raw = data.subarray(dataStart, dataEnd);
  if (header.includes('/FlateDecode')) {
    try {
      const inflated = await inflateZlib(raw);
      return {header, bytes: inflated};
    } catch {
      return {header, bytes: raw};
    }
  }
  return {header, bytes: raw};
}

async function expandObjectStreams(
  data: Uint8Array,
  latin1: string,
  objs: Map<number, PdfObjectEntry>,
): Promise<Map<number, string>> {
  const virtualBodies = new Map<number, string>();
  for (const [oid, entry] of objs.entries()) {
    const quick = latin1.slice(entry.bodyStart, Math.min(entry.bodyEnd, entry.bodyStart + 600));
    if (!/\/Type\s*\/ObjStm\b/.test(quick)) continue;

    const {header, bytes} = await getObjectStream(data, latin1, objs, oid);
    if (bytes.byteLength === 0) continue;

    const nMatch = header.match(/\/N\s+(\d+)\b/);
    const firstMatch = header.match(/\/First\s+(\d+)\b/);
    if (!nMatch || !firstMatch) continue;

    const count = parseInt(nMatch[1], 10);
    const first = parseInt(firstMatch[1], 10);
    if (count <= 0 || first <= 0 || first > bytes.byteLength) continue;

    const text = bytesToLatin1(bytes);
    const headerTokens = text.slice(0, first).trim().split(/\s+/);
    const pairs: Array<{id: number; offset: number}> = [];
    for (let i = 0; i + 1 < headerTokens.length && pairs.length < count; i += 2) {
      const id = parseInt(headerTokens[i], 10);
      const relOff = parseInt(headerTokens[i + 1], 10);
      if (Number.isFinite(id) && Number.isFinite(relOff) && relOff >= 0) {
        pairs.push({id, offset: first + relOff});
      }
    }

    for (let i = 0; i < pairs.length; i++) {
      const start = pairs[i].offset;
      const end = i + 1 < pairs.length ? pairs[i + 1].offset : text.length;
      if (start >= 0 && start < end && end <= text.length) {
        const body = text.slice(start, end).trim();
        if (body && !objs.has(pairs[i].id)) {
          virtualBodies.set(pairs[i].id, body);
        }
      }
    }
  }
  return virtualBodies;
}

function getObjectBody(
  latin1: string,
  objs: Map<number, PdfObjectEntry>,
  virtualBodies: Map<number, string>,
  oid: number,
): string {
  const v = virtualBodies.get(oid);
  if (v !== undefined) return v;
  const entry = objs.get(oid);
  return entry ? latin1.slice(entry.bodyStart, entry.bodyEnd) : '';
}

function extractPageObjectBodies(
  latin1: string,
  objs: Map<number, PdfObjectEntry>,
  virtualBodies: Map<number, string>,
): string[] {
  const pageOids: number[] = [];
  const visitedNodes = new Set<number>();

  const allOids = new Set<number>([...objs.keys(), ...virtualBodies.keys()]);

  const collectKids = (nodeOid: number) => {
    if (visitedNodes.has(nodeOid)) return;
    visitedNodes.add(nodeOid);
    const body = getObjectBody(latin1, objs, virtualBodies, nodeOid);
    if (!body) return;
    if (/\/Type\s*\/Page\b(?!s)/.test(body)) {
      pageOids.push(nodeOid);
      return;
    }
    if (/\/Type\s*\/Pages\b/.test(body)) {
      const km = body.match(/\/Kids\s*\[([^\]]+)\]/);
      if (km) {
        const refRe = /(\d+)\s+\d+\s+R/g;
        let rm: RegExpExecArray | null;
        while ((rm = refRe.exec(km[1])) !== null) {
          collectKids(parseInt(rm[1], 10));
        }
      }
    }
  };

  for (const oid of allOids) {
    const body = getObjectBody(latin1, objs, virtualBodies, oid);
    if (/\/Type\s*\/Pages\b/.test(body) && !body.includes('/Parent')) {
      collectKids(oid);
    }
  }
  if (pageOids.length === 0) {
    const sorted = Array.from(allOids).sort((a, b) => a - b);
    for (const oid of sorted) {
      const body = getObjectBody(latin1, objs, virtualBodies, oid);
      if (/\/Type\s*\/Page\b(?!s)/.test(body)) {
        pageOids.push(oid);
      }
    }
  }
  return pageOids.map((oid) => getObjectBody(latin1, objs, virtualBodies, oid));
}

async function getPageStreamText(
  data: Uint8Array,
  latin1: string,
  objs: Map<number, PdfObjectEntry>,
  pageBody: string,
): Promise<string> {
  const cids: number[] = [];
  const cm = pageBody.match(/\/Contents\s+(\d+)\s+\d+\s+R/);
  if (cm) {
    cids.push(parseInt(cm[1], 10));
  } else {
    const cm2 = pageBody.match(/\/Contents\s*\[([^\]]+)\]/);
    if (cm2) {
      const refRe = /(\d+)\s+\d+\s+R/g;
      let rm: RegExpExecArray | null;
      while ((rm = refRe.exec(cm2[1])) !== null) {
        cids.push(parseInt(rm[1], 10));
      }
    }
  }
  const chunks: string[] = [];
  for (const cid of cids) {
    const {bytes} = await getObjectStream(data, latin1, objs, cid);
    chunks.push(bytesToLatin1(bytes));
  }
  return chunks.join('\n');
}

function extractTmTexts(stream: string): Array<[number, number, string]> {
  const items: Array<[number, number, string]> = [];
  const re =
    /1\s+0\s+0\s+1\s+([0-9.]+)\s+([0-9.]+)\s+Tm\s+(?:\(((?:\\.|[^\\)])*)\)\s*Tj|\[((?:\\.|[^\]])*)\]\s*TJ)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stream)) !== null) {
    const x = parseFloat(m[1]);
    const y = parseFloat(m[2]);
    let txt = '';
    if (m[3] !== undefined) {
      txt = unescapePdfStr(m[3]);
    } else if (m[4] !== undefined) {
      const innerRe = /\(((?:\\.|[^\\)])*)\)/g;
      let im: RegExpExecArray | null;
      const parts: string[] = [];
      while ((im = innerRe.exec(m[4])) !== null) {
        parts.push(unescapePdfStr(im[1]));
      }
      txt = parts.join('').trim();
    }
    if (txt) {
      items.push([x, y, txt]);
    }
  }
  return items;
}

function extractCoverTitle(stream: string): string {
  const candidates: string[] = [];
  const tjArrRe = /\[((?:\\.|[^\]])*)\]\s*TJ/g;
  let m: RegExpExecArray | null;
  while ((m = tjArrRe.exec(stream)) !== null) {
    const innerRe = /\(((?:\\.|[^\\)])*)\)/g;
    let im: RegExpExecArray | null;
    const parts: string[] = [];
    while ((im = innerRe.exec(m[1])) !== null) {
      parts.push(unescapePdfStr(im[1]));
    }
    const combined = cleanPdfText(parts.join(''));
    if (combined) candidates.push(combined);
  }
  const tjRe = /\(((?:\\.|[^\\)])*)\)\s*Tj/g;
  while ((m = tjRe.exec(stream)) !== null) {
    const cleaned = cleanPdfText(unescapePdfStr(m[1]));
    if (cleaned) candidates.push(cleaned);
  }
  for (const cand of candidates) {
    if (isUsableCatalogTitle(cand)) return cand;
  }
  return '';
}

function parsePlatePageItems(items: Array<[number, number, string]>): {
  plateNo: string;
  titleEn: string;
  titleEs: string;
  rows: ParsedPlateRow[];
} | null {
  let plateNo = '';
  let titleEn = '';
  let titleEs = '';
  const tableItems: Array<[number, number, string]> = [];

  for (const [x, y, rawTxt] of items) {
    const txt = cleanPdfText(rawTxt);
    if (!txt) continue;
    if (y >= 525) {
      const upper = txt.toUpperCase();
      if (upper.startsWith('LÁMINA') || upper.startsWith('LAMINA')) {
        const m = txt.match(/(\d+[A-Z]?)/i);
        if (m) plateNo = m[1];
      } else if (
        upper === 'MD SUITE MCL' ||
        upper === 'ES' ||
        upper === '2R' ||
        upper === 'REFACCIONES MD' ||
        upper === 'REFACCIONES 2R'
      ) {
        continue;
      } else if (y >= 558 && x >= 380) {
        titleEn = `${titleEn} ${txt}`.trim();
      } else if (y >= 525 && y < 558 && x >= 380) {
        titleEs = `${titleEs} ${txt}`.trim();
      }
    } else if (y > 40 && y < 504) {
      if (
        txt === 'No.' ||
        txt === 'Código' ||
        txt === 'Codigo' ||
        txt === 'Descripción (EN / ES)' ||
        txt === 'Cant.' ||
        txt === 'Notas' ||
        txt === 'ES'
      ) {
        continue;
      }
      tableItems.push([x, y, txt]);
    }
  }

  if (!plateNo) return null;

  const codeAnchors = tableItems
    .filter(([x]) => x >= 450 && x < 515)
    .sort((a, b) => b[1] - a[1]);

  if (codeAnchors.length === 0) {
    return {plateNo, titleEn, titleEs: titleEs || titleEn, rows: []};
  }

  const buckets: Array<Array<[number, number, string]>> = codeAnchors.map(() => []);
  for (const it of tableItems) {
    const [, y] = it;
    let bestI = 0;
    let bestDist = Math.abs(codeAnchors[0][1] - y);
    for (let i = 1; i < codeAnchors.length; i++) {
      const d = Math.abs(codeAnchors[i][1] - y);
      if (d < bestDist) {
        bestDist = d;
        bestI = i;
      }
    }
    if (bestDist <= 20.0) {
      buckets[bestI].push(it);
    }
  }

  const rows: ParsedPlateRow[] = [];
  for (let idx = 0; idx < codeAnchors.length; idx++) {
    const anchor = codeAnchors[idx];
    const rowY = anchor[1];
    const code = anchor[2].trim();
    if (!code) continue;

    let figNo = '';
    const descEnParts: string[] = [];
    const descEsParts: string[] = [];
    let qty = '';
    const notesParts: string[] = [];

    const sortedBucket = [...buckets[idx]].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    for (const [x, y, txt] of sortedBucket) {
      if (x >= 420 && x < 450) {
        figNo = txt.trim();
      } else if (x >= 450 && x < 515) {
        continue;
      } else if (x >= 515 && x < 712) {
        if (y >= rowY + 1.5) descEnParts.push(txt.trim());
        else descEsParts.push(txt.trim());
      } else if (x >= 712 && x < 745) {
        qty = txt.trim();
      } else if (x >= 745) {
        notesParts.push(txt.trim());
      }
    }

    const descEn = descEnParts.join(' ').trim();
    const descEs = descEsParts.join(' ').trim() || descEn;

    rows.push({
      figNo,
      code: code.toUpperCase().replace(/\s+/g, ''),
      descEn,
      descEs,
      qty: qty || '1',
      notes: notesParts.join(' ').trim(),
    });
  }

  return {plateNo, titleEn, titleEs: titleEs || titleEn, rows};
}

function extractBalancedDict(source: string, openIdx: number): string {
  let depth = 0;
  for (let i = openIdx; i < source.length - 1; i++) {
    if (source[i] === '<' && source[i + 1] === '<') {
      depth += 1;
      i += 1;
    } else if (source[i] === '>' && source[i + 1] === '>') {
      depth -= 1;
      i += 1;
      if (depth === 0) {
        return source.slice(openIdx + 2, i - 1);
      }
    }
  }
  return '';
}

function extractXObjectMap(
  pageBody: string,
  latin1: string,
  objs: Map<number, PdfObjectEntry>,
  virtualBodies: Map<number, string>,
): Record<string, number> {
  let resourceBody = pageBody;
  const resRef = pageBody.match(/\/Resources\s+(\d+)\s+\d+\s+R/);
  if (resRef) {
    resourceBody += '\n' + getObjectBody(latin1, objs, virtualBodies, parseInt(resRef[1], 10));
  }

  let xobjDictStr = '';
  const xobjKeyMatch = /\/XObject\s*<</.exec(resourceBody);
  if (xobjKeyMatch) {
    const openIdx = xobjKeyMatch.index + xobjKeyMatch[0].length - 2;
    xobjDictStr = extractBalancedDict(resourceBody, openIdx);
  } else {
    const xmRef = resourceBody.match(/\/XObject\s+(\d+)\s+\d+\s+R/);
    if (xmRef) {
      xobjDictStr = getObjectBody(latin1, objs, virtualBodies, parseInt(xmRef[1], 10));
    }
  }
  if (!xobjDictStr) return {};

  const map: Record<string, number> = {};
  const re = /\/([A-Za-z0-9._-]+)\s+(\d+)\s+\d+\s+R/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xobjDictStr)) !== null) {
    map[m[1]] = parseInt(m[2], 10);
  }
  return map;
}

function detectSupportedImageMime(bytes: Uint8Array): 'image/jpeg' | 'image/png' | null {
  if (bytes.byteLength < 12) return null;
  // JPEG SOI marker FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  // PNG signature 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  return null;
}

/**
 * Pure (DOM-free) parser for MD Suite MCL 2R PDF documents.
 * Directly testable in Node.js via node:test against real PDF binaries.
 */
export async function parseMdSuitePdfStructure(
  pdfBytes: Uint8Array,
  fileName: string,
): Promise<ParsedPdfCatalogStructure> {
  const latin1 = bytesToLatin1(pdfBytes);
  const objs = parsePdfObjects(pdfBytes, latin1);
  const virtualBodies = await expandObjectStreams(pdfBytes, latin1, objs);
  const pageBodies = extractPageObjectBodies(latin1, objs, virtualBodies);
  if (pageBodies.length === 0) {
    throw new Error(`No se encontraron páginas válidas en "${fileName}".`);
  }

  const p1Stream = await getPageStreamText(pdfBytes, latin1, objs, pageBodies[0]);
  const coverTitle = extractCoverTitle(p1Stream);
  const meta = inferMetaFromFilename(fileName, coverTitle);

  const platesByNo = new Map<string, ParsedPdfPlate>();
  const plateOrder: string[] = [];
  const xobjMapGlobal: Record<string, number> = {};
  let partCount = 0;

  for (let i = 1; i < pageBodies.length; i++) {
    const pIdx = i + 1;
    const pageBody = pageBodies[i];
    const xobjMap = extractXObjectMap(pageBody, latin1, objs, virtualBodies);
    Object.assign(xobjMapGlobal, xobjMap);

    const stream = await getPageStreamText(pdfBytes, latin1, objs, pageBody);
    if (stream.trim().length < 100) continue;

    const items = extractTmTexts(stream);
    const parsed = parsePlatePageItems(items);
    if (!parsed) continue;

    const plateNo = parsed.plateNo;
    const imgMatch = stream.match(/\/([A-Za-z0-9._-]+)\s+Do\b/);
    const imgRef = imgMatch ? imgMatch[1] : '';

    let plate = platesByNo.get(plateNo);
    if (!plate) {
      const pad = /^\d+$/.test(plateNo) ? plateNo.padStart(3, '0') : slugify(plateNo);
      const plateId = `${meta.id}::p${pad}`;
      const imageRelPath = `plates/${meta.id}/plate_${pad}.webp`;

      let rawImageBytes: Uint8Array | null = null;
      // Prefer page-local XObject map first to avoid cross-page name collisions
      const candidateRefs: string[] = [];
      const doRe = /\/([A-Za-z0-9._-]+)\s+Do\b/g;
      let dm: RegExpExecArray | null;
      while ((dm = doRe.exec(stream)) !== null) {
        if (!candidateRefs.includes(dm[1])) candidateRefs.push(dm[1]);
      }
      if (imgRef && !candidateRefs.includes(imgRef)) candidateRefs.unshift(imgRef);

      for (const refName of candidateRefs) {
        const oid = xobjMap[refName] ?? xobjMapGlobal[refName];
        if (oid === undefined || !objs.has(oid)) continue;
        const {header, bytes} = await getObjectStream(pdfBytes, latin1, objs, oid);
        if (bytes.byteLength <= 200) continue;
        if (header.includes('/Subtype') && !/\/Subtype\s*\/Image\b/.test(header)) continue;
        if (detectSupportedImageMime(bytes)) {
          // Copy slice so retaining the plate doesn't pin the whole PDF buffer
          rawImageBytes = new Uint8Array(bytes);
          break;
        }
      }

      plate = {
        plateId,
        plateNo,
        titleEn: parsed.titleEn,
        titleEs: parsed.titleEs,
        imageRelPath,
        pdfSpreadPages: [pIdx],
        rawImageBytes,
        rows: [],
      };
      platesByNo.set(plateNo, plate);
      plateOrder.push(plateNo);
    } else {
      plate.pdfSpreadPages.push(pIdx);
    }

    for (const row of parsed.rows) {
      plate.rows.push(row);
      partCount += 1;
    }
  }

  return {
    meta,
    plates: plateOrder.map((pno) => platesByNo.get(pno)!),
    partCount,
  };
}

function canvasToWebpBlob(canvas: HTMLCanvasElement, quality = 0.86): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('No se pudo codificar la imagen a WebP.'));
      },
      'image/webp',
      quality,
    );
  });
}

async function convertRawImageToTrimmedWebp(
  imageBytes: Uint8Array,
  mime: 'image/jpeg' | 'image/png',
  quality = 0.86,
): Promise<{blob: Blob; width: number; height: number; decoded: boolean}> {
  const copy = new Uint8Array(imageBytes.byteLength);
  copy.set(imageBytes);
  const srcBlob = new Blob([copy], {type: mime});
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(srcBlob);
  } catch {
    return {blob: new Blob([]), width: 768, height: 962, decoded: false};
  }
  try {
    const maxSide = 1280;
    let workW = bitmap.width;
    let workH = bitmap.height;
    if (workW > maxSide || workH > maxSide) {
      const preScale = Math.min(maxSide / workW, maxSide / workH);
      workW = Math.max(1, Math.round(workW * preScale));
      workH = Math.max(1, Math.round(workH * preScale));
    }

    const work = document.createElement('canvas');
    work.width = workW;
    work.height = workH;
    const wCtx = work.getContext('2d', {willReadFrequently: true});
    if (!wCtx) throw new Error('Canvas 2D no disponible.');
    wCtx.fillStyle = '#FFFFFF';
    wCtx.fillRect(0, 0, workW, workH);
    wCtx.drawImage(bitmap, 0, 0, workW, workH);

    // Trim excessive pure-white borders (4% fuzz) while preserving 20px safe padding
    const imgData = wCtx.getImageData(0, 0, workW, workH).data;
    const threshold = 244;
    let minX = workW;
    let minY = workH;
    let maxX = -1;
    let maxY = -1;

    for (let y = 0; y < workH; y++) {
      const rowOffset = y * workW * 4;
      for (let x = 0; x < workW; x++) {
        const i = rowOffset + x * 4;
        if (imgData[i] < threshold || imgData[i + 1] < threshold || imgData[i + 2] < threshold) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (maxX < minX || maxY < minY) {
      minX = 0;
      minY = 0;
      maxX = workW - 1;
      maxY = workH - 1;
    }

    const pad = 20;
    const cropW = maxX - minX + 1;
    const cropH = maxY - minY + 1;
    let outW = cropW + pad * 2;
    let outH = cropH + pad * 2;

    if (outW > maxSide || outH > maxSide) {
      const scale = Math.min(maxSide / outW, maxSide / outH);
      outW = Math.round(outW * scale);
      outH = Math.round(outH * scale);
    }

    const out = document.createElement('canvas');
    out.width = outW;
    out.height = outH;
    const oCtx = out.getContext('2d');
    if (!oCtx) throw new Error('Canvas 2D no disponible.');
    oCtx.fillStyle = '#FFFFFF';
    oCtx.fillRect(0, 0, outW, outH);
    const scaleX = outW / (cropW + pad * 2);
    const scaleY = outH / (cropH + pad * 2);
    oCtx.drawImage(
      work,
      minX,
      minY,
      cropW,
      cropH,
      pad * scaleX,
      pad * scaleY,
      cropW * scaleX,
      cropH * scaleY,
    );

    try {
      const blob = await canvasToWebpBlob(out, quality);
      return {blob, width: outW, height: outH, decoded: true};
    } catch {
      // Decoding succeeded, only WebP encoder failed: safe to keep verified original JPEG/PNG
      return {blob: srcBlob, width: bitmap.width, height: bitmap.height, decoded: true};
    }
  } finally {
    bitmap.close();
  }
}

export async function generateCoverWebpBlob(
  meta: InferredCatalogMeta,
  plateCount: number,
  partCount: number,
): Promise<Blob> {
  const W = 640;
  const H = 860;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D no disponible.');

  // Institutional blue gradient matching extract_catalog_2r.py
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, '#091E3A');
  grad.addColorStop(1, '#0B5ED7');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // Subtle decorative circles
  ctx.fillStyle = 'rgba(0, 180, 216, 0.16)';
  ctx.beginPath();
  ctx.arc(560, 120, 220, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
  ctx.beginPath();
  ctx.arc(80, 780, 200, 0, Math.PI * 2);
  ctx.fill();

  // Inner glass border
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(36, 36, W - 72, H - 72, 22);
  ctx.stroke();

  // MD Badge
  ctx.fillStyle = '#00B4D8';
  ctx.beginPath();
  ctx.roundRect(72, 72, 68, 68, 16);
  ctx.fill();
  ctx.fillStyle = '#091E3A';
  ctx.font = '800 30px "Barlow Semi Condensed", system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText('MD', 106, 107);

  // Top label
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#E0F2FE';
  ctx.font = '700 18px "Barlow", system-ui, sans-serif';
  ctx.fillText('REFACCIONES 2R', 156, 82);
  ctx.fillStyle = 'rgba(224, 242, 254, 0.8)';
  ctx.font = '500 15px "Barlow", system-ui, sans-serif';
  ctx.fillText(meta.revision ? `REV. ${meta.revision}` : '2R · EDICIÓN MD', 156, 108);

  // Accent bar
  ctx.fillStyle = '#00B4D8';
  ctx.fillRect(72, 214, 72, 6);

  // Model family title
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 54px "Barlow Semi Condensed", system-ui, sans-serif';
  ctx.fillText((meta.modelFamily || '2R').toUpperCase(), 72, 240, W - 144);

  // Version subtitle
  ctx.fillStyle = '#E0F2FE';
  ctx.font = '700 30px "Barlow Semi Condensed", system-ui, sans-serif';
  ctx.fillText(meta.version || 'Catálogo de Refacciones 2R', 72, 308, W - 144);

  // Centered 2 RUEDAS pill
  ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.beginPath();
  ctx.roundRect(72, 660, 150, 44, 10);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 18px "Barlow", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('2 RUEDAS', 147, 683);

  // Bottom stats
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
  ctx.font = '600 20px "Barlow", system-ui, sans-serif';
  ctx.fillText(`${plateCount} láminas · ${partCount} refacciones`, 72, 726, W - 144);

  ctx.fillStyle = 'rgba(224, 242, 254, 0.72)';
  ctx.font = '500 15px "Barlow", system-ui, sans-serif';
  ctx.fillText(meta.displayTitle || meta.name, 72, 762, W - 144);

  return canvasToWebpBlob(canvas, 0.88);
}

export interface ExtractedCatalogResult {
  bundle: MasterCatalogIndex;
  assets: Map<string, Blob>;
  catalogMeta: CatalogMeta;
}

/**
 * Full browser-side pipeline: parses an MD Suite MCL 2R PDF, converts every unique
 * diagram to trimmed WebP HD, generates its institutional blue cover WebP, and
 * returns both the MasterCatalogIndex bundle and the WebP asset blobs.
 */
export async function extractCatalogFromPdfBytes(
  pdfBytes: Uint8Array,
  fileName: string,
  options: {
    onProgress?: (donePlates: number, totalPlates: number) => void;
    signal?: AbortSignal;
  } = {},
): Promise<ExtractedCatalogResult> {
  const {onProgress, signal} = options;
  const parsed = await parseMdSuitePdfStructure(pdfBytes, fileName);

  if (parsed.plates.length === 0) {
    throw new Error(
      `El PDF "${fileName}" no contiene láminas con el formato MD Suite MCL reconocido (puede ser un boletín de actualización o un PDF sin tabla de refacciones).`,
    );
  }

  const assets = new Map<string, Blob>();
  const platesOut: PlateInfo[] = [];
  const partsOut: PartEntry[] = [];
  const totalPlates = parsed.plates.length;

  onProgress?.(0, totalPlates);

  for (let i = 0; i < parsed.plates.length; i++) {
    if (signal?.aborted) {
      throw new DOMException('Importación cancelada por el usuario.', 'AbortError');
    }
    const p = parsed.plates[i];
    let width = 768;
    let height = 962;

    if (p.rawImageBytes) {
      const mime = detectSupportedImageMime(p.rawImageBytes);
      if (mime) {
        try {
          const webp = await convertRawImageToTrimmedWebp(p.rawImageBytes, mime, 0.86);
          if (webp.decoded && webp.blob.size > 0) {
            assets.set(p.imageRelPath, webp.blob);
            width = webp.width;
            height = webp.height;
          }
        } catch {
          // Do not cache corrupt/undecodable image streams into IndexedDB
        }
      }
    }

    platesOut.push({
      id: p.plateId,
      catalogId: parsed.meta.id,
      plateNo: p.plateNo,
      titleEn: p.titleEn,
      titleEs: p.titleEs,
      imagePath: p.imageRelPath,
      width,
      height,
      pdfSpreadPages: p.pdfSpreadPages,
    });

    for (const row of p.rows) {
      const part: PartEntry = {
        code: row.code,
        catalogId: parsed.meta.id,
        plateId: p.plateId,
        figNo: row.figNo,
        descEn: row.descEn,
        descEs: row.descEs,
        qty: {std: row.qty},
        lpgOnly: false,
      };
      if (row.notes) part.notes = row.notes;
      partsOut.push(part);
    }

    onProgress?.(i + 1, totalPlates);
  }

  const coverRelPath = `covers/${parsed.meta.id}.webp`;
  const coverBlob = await generateCoverWebpBlob(parsed.meta, platesOut.length, partsOut.length);
  assets.set(coverRelPath, coverBlob);

  const today = new Date().toISOString().slice(0, 10);
  const catalogMeta: CatalogMeta = {
    id: parsed.meta.id,
    name: parsed.meta.name,
    segment: '2R',
    modelFamily: parsed.meta.modelFamily,
    version: parsed.meta.version,
    year: parsed.meta.year || parsed.meta.revision,
    revision: parsed.meta.revision,
    plateCount: platesOut.length,
    partCount: partsOut.length,
    coverPath: coverRelPath,
    updatedAt: today,
  };

  const bundle: MasterCatalogIndex = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    catalogs: [catalogMeta],
    plates: platesOut,
    parts: partsOut,
    replacements: [],
    kits: [],
  };

  return {bundle, assets, catalogMeta};
}

// Keep helper exported so TS doesn't flag unused imports if refactored
export {latin1ToBytes};
