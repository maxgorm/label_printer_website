import assert from 'node:assert/strict';
import { test } from 'node:test';
import handler from '../api/subscribe.js';

const CONFIGURED = { RESEND_API_KEY: 're_placeholder', RESEND_AUDIENCE_ID: 'aud_test' };

// `reply(method, path)` returns [status, json] for each Resend call.
const DEFINED = { object: 'list', has_more: false, data: [{ id: 'prop', key: 'shipping_country', type: 'string' }] };
const ok = (method, path) => [200, method === 'GET' && path === '/contact-properties' ? DEFINED : { id: 'ok' }];

async function call(body, { env = CONFIGURED, reply = ok } = {}) {
  const calls = [];
  const realFetch = globalThis.fetch;
  const realError = console.error;
  const previous = Object.fromEntries(Object.keys(CONFIGURED).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(CONFIGURED)) {
    if (env[key] === undefined) delete process.env[key];
    else process.env[key] = env[key];
  }
  console.error = () => {};
  globalThis.fetch = async (input, init = {}) => {
    const { pathname } = new URL(String(input?.url || input));
    calls.push({ method: init.method, path: pathname, body: init.body ? JSON.parse(init.body) : undefined });
    const [status, json] = reply(init.method, pathname);
    return new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });
  };
  const res = {
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
  try {
    await handler({ method: 'POST', body }, res);
  } finally {
    globalThis.fetch = realFetch;
    console.error = realError;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  return { res, calls };
}

test('a waitlist signup joins the existing audience and saves the country', async () => {
  const { res, calls } = await call({ email: ' sam@example.com ', country: 'de' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls.map((c) => c.method), ['POST', 'GET', 'PATCH']);
  assert.equal(calls[0].path, '/audiences/aud_test/contacts');
  assert.equal(calls[0].body.email, 'sam@example.com');
  assert.deepEqual(calls[2].body.properties, { shipping_country: 'DE' });
});

test('a signup without a country only adds the contact', async () => {
  const { res, calls } = await call({ email: 'sam@example.com' });
  assert.equal(res.statusCode, 200);
  assert.equal(calls.length, 1);
});

test('the first signup defines the country property, then saves it', async () => {
  const { res, calls } = await call({ email: 'sam@example.com', country: 'FR' }, {
    // Resend answers 200 to an update with an undefined property, so it can't be detected afterwards.
    reply: (method) => [200, method === 'GET' ? { object: 'list', has_more: false, data: [] } : { id: 'ok' }],
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls.map((c) => c.method), ['POST', 'GET', 'POST', 'PATCH']);
  assert.equal(calls[2].body.key, 'shipping_country');
  assert.equal(calls[2].body.type, 'string');
});

test('a country that cannot be saved does not fail the signup', async () => {
  const { res } = await call({ email: 'sam@example.com', country: 'FR' }, {
    reply: (method, path) => (path.startsWith('/audiences') ? [200, { id: 'ok' }] : [500, { name: 'application_error', message: 'boom' }]),
  });
  assert.equal(res.statusCode, 200);
});

test('someone already on the list still gets their country saved', async () => {
  const { res, calls } = await call({ email: 'sam@example.com', country: 'FR' }, {
    reply: (method, path) => (path.startsWith('/audiences')
      ? [409, { name: 'validation_error', message: 'Contact already exists' }]
      : ok(method, path)),
  });
  assert.equal(res.statusCode, 200);
  assert.equal(calls.at(-1).method, 'PATCH');
});

test('success is never reported when the contact was not added', async () => {
  const failed = (name) => ({ reply: () => [400, { name, message: 'no' }] });
  assert.equal((await call({ email: 'a@b.co', country: 'DE' }, failed('restricted_api_key'))).res.statusCode, 502);
  assert.equal((await call({ email: 'a@b.co', country: 'DE' }, failed('validation_error'))).res.statusCode, 400);
  const unconfigured = await call({ email: 'a@b.co', country: 'DE' }, { env: {} });
  assert.equal(unconfigured.res.statusCode, 503);
  assert.equal(unconfigured.calls.length, 0);
});

test('bad input never reaches Resend', async () => {
  for (const body of [undefined, {}, { email: 'nope' }, { email: 42 }, { email: 'a@b.co', country: 'Germany' }]) {
    const { res, calls } = await call(body);
    assert.equal(res.statusCode, 400, JSON.stringify(body));
    assert.equal(calls.length, 0);
  }
});
