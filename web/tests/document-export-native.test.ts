import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { Capacitor } from '@capacitor/core';

// Register the actual Capacitor proxy only after installing the test's native header.
// This exercises the production begin/append/finish/abort sequence, not a second implementation.
test('native diagnostic ZIP transfer is chunked above 47 MiB and retries after failure or cancellation', async t => {
  const methods = ['beginDiagnosticExport', 'appendDiagnosticExport', 'finishDiagnosticExport', 'abortDiagnosticExport'];
  const calls: string[] = [];
  let stage: { token: string; size: number; offset: number; hash: ReturnType<typeof createHash> } | undefined;
  let attempt = 0;
  let expectedHash = '';
  let expectedSize = 0;
  const cap = Capacitor as unknown as Record<string, unknown>;
  const originals = new Map(['PluginHeaders', 'nativePromise'].map(key => [key, Object.getOwnPropertyDescriptor(cap, key)]));
  t.after(() => {
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(cap, key, descriptor); else delete cap[key];
    }
  });
  t.mock.method(Capacitor, 'isNativePlatform', () => true);
  Object.defineProperty(cap, 'PluginHeaders', { configurable: true, value: [{ name: 'DocumentExport', methods: methods.map(name => ({ name, rtype: 'promise' })) }] });
  Object.defineProperty(cap, 'nativePromise', { configurable: true, value: async (plugin: string, method: string, opts: Record<string, unknown>) => {
    assert.equal(plugin, 'DocumentExport');
    calls.push(method);
    switch (method) {
      case 'beginDiagnosticExport':
        assert.equal(stage, undefined);
        assert.equal(opts.size, expectedSize);
        assert.equal(opts.name, 'diagnostics.zip');
        assert.equal(opts.mimeType, 'application/zip');
        stage = { token: `attempt-${++attempt}`, size: expectedSize, offset: 0, hash: createHash('sha256') };
        return { token: stage.token };
      case 'appendDiagnosticExport': {
        assert.ok(stage);
        assert.equal(opts.token, stage.token);
        assert.equal(opts.offset, stage.offset);
        assert.equal(typeof opts.dataBase64, 'string');
        const block = Buffer.from(opts.dataBase64 as string, 'base64');
        assert.ok(block.length > 0 && block.length <= 256 * 1024);
        stage.hash.update(block);
        stage.offset += block.length;
        break;
      }
      case 'finishDiagnosticExport':
        assert.ok(stage);
        assert.equal(opts.token, stage.token);
        assert.equal(opts.saveOnly, true);
        assert.equal(stage.offset, stage.size);
        assert.equal(stage.hash.digest('hex'), expectedHash);
        if (attempt === 1) throw Error('Synchronous picker failure');
        return { saved: attempt === 3, opened: false };
      case 'abortDiagnosticExport':
        assert.ok(stage);
        assert.equal(opts.token, stage.token);
        stage = undefined;
        break;
      default: assert.fail(`Unexpected unchunked transfer: ${method}`);
    }
  } });
  const { exportDocument } = await import('../src/document-export.ts');
  const large = Buffer.alloc(48 * 1024 * 1024 + 17, 0x5a);
  large[0] = 0x50; large[1] = 0x4b; large[large.length - 1] = 0xff;
  const send = async (bytes: Uint8Array) => {
    expectedSize = bytes.length;
    expectedHash = createHash('sha256').update(bytes).digest('hex');
    const result = await exportDocument({ name: 'diagnostics.zip', mimeType: 'application/zip', bytes, diagnosticArchive: true });
    return result;
  };
  await assert.rejects(send(large), /Synchronous picker failure/);
  assert.equal(stage, undefined);
  assert.equal(calls.filter(method => method === 'appendDiagnosticExport').length, Math.ceil(large.length / (256 * 1024)));
  assert.equal(calls.at(-1), 'abortDiagnosticExport');
  assert.deepEqual(await send(new Uint8Array([0x50, 0x4b, 3])), { saved: false, opened: false });
  assert.equal(stage, undefined);
  assert.deepEqual(await send(new Uint8Array([0x50, 0x4b, 4])), { saved: true, opened: false, saveConfirmed: true });
  assert.equal(stage, undefined);
  assert.equal(calls.filter(method => method === 'abortDiagnosticExport').length, 3);
});
