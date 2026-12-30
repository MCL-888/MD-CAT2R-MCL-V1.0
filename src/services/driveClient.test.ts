import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDriveFolderQuery,
  findMatchingLoadedCatalog,
  parseDriveFolderId,
  pickPreferredSharedFolder,
} from './driveClient';
import type {CatalogMeta} from '../types/catalog';

const LOADED: CatalogMeta[] = [
  {
    id: 'avenger_150_street_bsiv_2023_08',
    name: 'Avenger 150 Street BSIV (2023-08)',
    segment: '2R',
    modelFamily: 'Avenger',
    version: '150 Street BSIV',
    year: '2023',
    revision: '2023-08',
    plateCount: 51,
    partCount: 727,
    updatedAt: '2026-12-28',
  },
];

test('parseDriveFolderId extracts IDs from standard URLs, query params, and raw IDs', () => {
  assert.equal(
    parseDriveFolderId('https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWx'),
    '1AbCdEfGhIjKlMnOpQrStUvWx',
  );
  assert.equal(
    parseDriveFolderId('https://drive.google.com/drive/u/0/folders/1AbCdEfGhIjKlMnOpQrStUvWx?usp=sharing'),
    '1AbCdEfGhIjKlMnOpQrStUvWx',
  );
  assert.equal(
    parseDriveFolderId('https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQrStUvWx'),
    '1AbCdEfGhIjKlMnOpQrStUvWx',
  );
  assert.equal(parseDriveFolderId('1AbCdEfGhIjKlMnOpQrStUvWx'), '1AbCdEfGhIjKlMnOpQrStUvWx');
  assert.equal(parseDriveFolderId('not a url'), '');
  assert.equal(parseDriveFolderId(''), '');
});

test('findMatchingLoadedCatalog recognizes uploaded variants of loaded 2R catalogs', () => {
  assert.equal(
    findMatchingLoadedCatalog('Avenger-150_Street_BSIV__2023_08__ES_047e0e70.pdf', LOADED)?.id,
    'avenger_150_street_bsiv_2023_08',
  );
  assert.equal(
    findMatchingLoadedCatalog('Avenger 150 Street BSIV (2023 08)_ES.pdf', LOADED)?.id,
    'avenger_150_street_bsiv_2023_08',
  );
  assert.equal(
    findMatchingLoadedCatalog('Pulsar-150_Neon__2024_01__ES.pdf', LOADED),
    undefined,
  );
});

test('buildDriveFolderQuery prioritizes parentId over sharedWithMe and root', () => {
  assert.match(buildDriveFolderQuery({parentId: 'sharedFolder123', sharedWithMe: false}), /'sharedFolder123' in parents/);
  assert.match(buildDriveFolderQuery({sharedWithMe: true}), /sharedWithMe = true/);
  assert.match(buildDriveFolderQuery({}), /'root' in parents/);
});

test('pickPreferredSharedFolder auto-selects unique shared folder or catalog-named folder', () => {
  const mime = 'application/vnd.google-apps.folder';
  assert.equal(pickPreferredSharedFolder([]), undefined);
  assert.equal(
    pickPreferredSharedFolder([{id: 'f1', name: 'Motos', mimeType: mime}])?.id,
    'f1',
  );
  assert.equal(
    pickPreferredSharedFolder([
      {id: 'f1', name: 'Facturas', mimeType: mime},
      {id: 'f2', name: 'Catálogos 2R Español', mimeType: mime},
    ])?.id,
    'f2',
  );
  assert.equal(
    pickPreferredSharedFolder([
      {id: 'f1', name: 'Facturas', mimeType: mime},
      {id: 'f2', name: 'Respaldo', mimeType: mime},
    ]),
    undefined,
  );
});
