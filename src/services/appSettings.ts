import type {AppSettings} from '../types/catalog';

const SETTINGS_KEY = 'md_catalogos_2r_settings_v1';
const PBKDF2_ITERATIONS = 100_000;

function isSafeRelativePath(s: string): boolean {
  if (s.startsWith('//') || s.includes('\\')) return false;
  return s.startsWith('./') || (s.startsWith('/') && !s.startsWith('//'));
}

function isSafeHttpUrl(s: string): boolean {
  try {
    const parsed = new URL(s);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function sanitizeBaseUrl(raw?: string): string {
  const s = String(raw || '').trim();
  if (!s) return './catalog-data/';
  if (isSafeRelativePath(s) || isSafeHttpUrl(s)) return s;
  return './catalog-data/';
}

export function sanitizeSuiteUrl(raw?: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (isSafeRelativePath(s) || isSafeHttpUrl(s)) return s;
  return '';
}

const ENV_BASE_URL = sanitizeBaseUrl(
  (import.meta as unknown as {env?: Record<string, string | undefined>}).env?.VITE_CATALOG_BASE_URL,
);
const ENV_SUITE_URL = sanitizeSuiteUrl(
  (import.meta as unknown as {env?: Record<string, string | undefined>}).env?.VITE_MD_SUITE_URL,
);

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'light',
  catalogBaseUrl: ENV_BASE_URL,
  mdSuiteUrl: ENV_SUITE_URL,
  lruMaxMb: 120,
  pinEnabled: false,
  pinHash: '',
};

export function loadAppSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return {...DEFAULT_SETTINGS};
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const rawBase = typeof parsed.catalogBaseUrl === 'string' ? parsed.catalogBaseUrl.trim() : '';
    const rawSuite = typeof parsed.mdSuiteUrl === 'string' ? parsed.mdSuiteUrl.trim() : '';
    return {
      theme: parsed.theme === 'dark' ? 'dark' : 'light',
      catalogBaseUrl: rawBase ? sanitizeBaseUrl(rawBase) : DEFAULT_SETTINGS.catalogBaseUrl,
      mdSuiteUrl: rawSuite ? sanitizeSuiteUrl(rawSuite) : DEFAULT_SETTINGS.mdSuiteUrl,
      lruMaxMb:
        typeof parsed.lruMaxMb === 'number' && parsed.lruMaxMb >= 10 && parsed.lruMaxMb <= 1000
          ? parsed.lruMaxMb
          : DEFAULT_SETTINGS.lruMaxMb,
      pinEnabled: Boolean(parsed.pinEnabled && parsed.pinHash),
      pinHash: typeof parsed.pinHash === 'string' ? parsed.pinHash : '',
    };
  } catch {
    return {...DEFAULT_SETTINGS};
  }
}

export function saveAppSettings(settings: AppSettings): void {
  try {
    const safeSettings: AppSettings = {
      ...settings,
      catalogBaseUrl: sanitizeBaseUrl(settings.catalogBaseUrl),
      mdSuiteUrl: sanitizeSuiteUrl(settings.mdSuiteUrl),
    };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(safeSettings));
  } catch {
    // ignore quota errors on small settings object
  }
}

export function applyTheme(theme: 'light' | 'dark'): void {
  document.documentElement.setAttribute('data-theme', theme);
  const meta = document.getElementById('metaThemeColor');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#060E1C' : '#091E3A');
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const clean = hex.length % 2 === 0 ? hex : `0${hex}`;
  const out = new Uint8Array(new ArrayBuffer(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function derivePbkdf2Hex(
  cleanPin: string,
  salt: Uint8Array<ArrayBuffer>,
): Promise<string> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(cleanPin),
    {name: 'PBKDF2'},
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    baseKey,
    256,
  );
  return bytesToHex(new Uint8Array(bits));
}

async function legacyHashPin(cleanPin: string): Promise<string> {
  const data = new TextEncoder().encode(`md_catalogos_2r::${cleanPin}`);
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', data);
    return bytesToHex(new Uint8Array(buf));
  }
  let h = 2166136261;
  for (let i = 0; i < data.length; i++) {
    h ^= data[i];
    h = Math.imul(h, 16777619);
  }
  return `fnv_${(h >>> 0).toString(16)}`;
}

export async function hashPin(pin: string): Promise<string> {
  const clean = String(pin || '').trim();
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.getRandomValues === 'function') {
    const salt = new Uint8Array(new ArrayBuffer(16));
    crypto.getRandomValues(salt);
    const derived = await derivePbkdf2Hex(clean, salt);
    return `pbkdf2$${bytesToHex(salt)}$${derived}`;
  }
  return legacyHashPin(clean);
}

export async function verifyPin(pin: string, expectedHash: string): Promise<boolean> {
  const clean = String(pin || '').trim();
  const expected = String(expectedHash || '');
  if (!clean || !expected) return false;

  if (expected.startsWith('pbkdf2$')) {
    if (typeof crypto === 'undefined' || !crypto.subtle) return false;
    const parts = expected.split('$');
    if (parts.length !== 3 || !/^[0-9a-f]+$/i.test(parts[1]) || !/^[0-9a-f]+$/i.test(parts[2])) {
      return false;
    }
    const derived = await derivePbkdf2Hex(clean, hexToBytes(parts[1]));
    return timingSafeEqual(derived, parts[2].toLowerCase());
  }

  const legacy = await legacyHashPin(clean);
  return timingSafeEqual(legacy, expected);
}
