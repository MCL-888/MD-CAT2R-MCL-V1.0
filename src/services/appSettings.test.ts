import test from 'node:test';
import assert from 'node:assert/strict';
import {hashPin, sanitizeBaseUrl, sanitizeSuiteUrl, verifyPin} from './appSettings';

test('sanitizeBaseUrl and sanitizeSuiteUrl block unsafe schemes and allow valid http/https/relative paths', () => {
  assert.equal(sanitizeBaseUrl('https://cdn.example.com/catalogs/'), 'https://cdn.example.com/catalogs/');
  assert.equal(sanitizeBaseUrl('./catalog-data/'), './catalog-data/');
  assert.equal(sanitizeBaseUrl('/catalog-data/'), '/catalog-data/');
  assert.equal(sanitizeBaseUrl('javascript:alert(1)'), './catalog-data/');
  assert.equal(sanitizeBaseUrl('data:text/html,<script>alert(1)</script>'), './catalog-data/');
  assert.equal(sanitizeBaseUrl('//evil.example.com/data/'), './catalog-data/');

  assert.equal(sanitizeSuiteUrl('https://mdsuite.example.com'), 'https://mdsuite.example.com');
  assert.equal(sanitizeSuiteUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeSuiteUrl('data:text/html,hi'), '');
  assert.equal(sanitizeSuiteUrl('//evil.example.com'), '');
  assert.equal(sanitizeSuiteUrl(''), '');
});

test('hashPin uses salted PBKDF2-SHA256 and verifyPin validates matching and wrong PINs', async () => {
  const hashA = await hashPin('1234');
  const hashB = await hashPin('1234');
  assert.ok(hashA.startsWith('pbkdf2$'));
  assert.notEqual(hashA, hashB, 'Each hash should use a unique random salt');
  assert.equal(await verifyPin('1234', hashA), true);
  assert.equal(await verifyPin('9999', hashA), false);
  assert.equal(await verifyPin('', hashA), false);
  assert.equal(await verifyPin('1234', 'pbkdf2$bad$format'), false);
});
