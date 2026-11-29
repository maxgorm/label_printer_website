import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import handler from '../api/asset-not-found.js';

test('missing assets return a 404 that is never cached', () => {
  const res = {
    headers: {},
    setHeader(key, value) { this.headers[key.toLowerCase()] = value; },
    status(code) { this.statusCode = code; return this; },
    send(value) { this.body = value; return this; },
  };
  handler({}, res);
  assert.equal(res.statusCode, 404);
  assert.equal(res.headers['cache-control'], 'no-store');
});

test('missing assets go to the 404 function and real assets keep their long cache', async () => {
  const { rewrites, headers } = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.equal(rewrites.find((r) => r.source === '/assets/(.*)')?.destination, '/api/asset-not-found');
  const assets = headers.find((h) => h.source === '/assets/(.*)');
  assert.equal(assets.headers.find((h) => h.key === 'Cache-Control').value, 'public, max-age=31536000, immutable');
});
