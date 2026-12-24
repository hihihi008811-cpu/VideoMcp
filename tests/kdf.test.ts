import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deriveClientKey } from '../shared/kdf';
import { isClientKey } from '../shared/validation';

test('the password key ignores email case and Unicode composition', async () => {
  const composed = await deriveClientKey('Lan@Example.com', 'mật khẩu rất dài'.normalize('NFC'));
  const decomposed = await deriveClientKey(' lan@example.com', 'mật khẩu rất dài'.normalize('NFD'));
  assert.ok(isClientKey(composed));
  assert.equal(composed, decomposed);
  assert.notEqual(composed, await deriveClientKey('minh@example.com', 'mật khẩu rất dài'));
});
