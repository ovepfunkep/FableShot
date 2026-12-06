import assert from 'node:assert/strict';
import test from 'node:test';
import { initializeDemoStorage } from '../src/app-storage.ts';
import { DEMO_ORIGIN, isDemoLocation } from '../src/demo-mode.ts';

test('only explicit dev demo mode at the canonical loopback origin can seed', () => {
  assert.equal(isDemoLocation(true, 'demo', DEMO_ORIGIN), true);
  assert.equal(isDemoLocation(false, 'demo', DEMO_ORIGIN), false);
  assert.equal(isDemoLocation(true, 'development', DEMO_ORIGIN), false);
  for (const origin of ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:4173', 'http://127.0.0.1:5174', 'http://localhost:5174',
    'https://localhost:5174', 'http://example.test:5174', 'https://ovepfunkep.github.io']) {
    assert.equal(isDemoLocation(true, 'demo', origin), false, origin);
  }
});

test('outside the demo browser guard startup rejects before touching storage or generating data', async () => {
  await assert.rejects(initializeDemoStorage((value): value is never => false, () => {
    assert.fail('Demo seed must not run here');
  }), /локальном адресе демо/);
});
