import { test } from 'node:test';
import assert from 'node:assert/strict';
import { issueStreamToken, verifyStreamToken, assertSigningKey } from './tokens.js';

const KEY = 'test-key';

test('token carries provider id p', () => {
  const tok = issueStreamToken({ sid: '1', t: 'live', sess: 'u1', p: 'elite' }, KEY);
  const v = verifyStreamToken(tok, KEY);
  assert.ok(v.ok);
  if (v.ok) assert.equal(v.payload.p, 'elite');
});

test('token without p still verifies (legacy)', () => {
  const tok = issueStreamToken({ sid: '1', t: 'live', sess: 'u1' }, KEY);
  const v = verifyStreamToken(tok, KEY);
  assert.ok(v.ok);
  if (v.ok) assert.equal(v.payload.p, undefined);
});

test('tampering with p breaks the signature', () => {
  const tok = issueStreamToken({ sid: '1', t: 'live', sess: 'u1', p: 'primary' }, KEY);
  const [payloadB64, sig] = tok.split('.');
  const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString());
  payload.p = 'elite';
  const forged = `${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${sig}`;
  assert.equal(verifyStreamToken(forged, KEY).ok, false);
});

test('wrong key and expired tokens are rejected', () => {
  const tok = issueStreamToken({ sid: '1', t: 'live', sess: 'u1' }, KEY);
  assert.equal(verifyStreamToken(tok, 'other').ok, false);
  const expired = issueStreamToken({ sid: '1', t: 'live', sess: 'u1' }, KEY, -10);
  assert.equal(verifyStreamToken(expired, KEY).ok, false);
});

test('assertSigningKey rejects placeholders and short keys without echoing them', () => {
  assert.throws(() => assertSigningKey('K', undefined), /Missing/);
  assert.throws(() => assertSigningKey('K', 'placeholder-pending-setup-secrets-sh'), (e: Error) => !e.message.includes('placeholder-pending'));
  assert.throws(() => assertSigningKey('K', 'short'), /not a real key/);
  const real = 'A'.repeat(10) + 'b9+/xQ2mZr7Lp0sT4vW8yN1cE5hK3jU6=';
  assert.equal(assertSigningKey('K', real), real);
});
