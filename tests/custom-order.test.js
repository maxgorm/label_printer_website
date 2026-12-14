import assert from 'node:assert/strict';
import { test } from 'node:test';
import handler, { buildCustomOrderEmail, validateCustomOrder } from '../api/custom-order.js';

const good = {
  name: 'Sam Rivera',
  email: 'Buyer@example.com',
  address: { line1: 'Musterstr. 1', city: 'Berlin', postal_code: '10115', country: 'de' },
  items: [
    { type: 'printer', product: 'duo', colors: ['pink', 'black'], quantity: 2 },
    { type: 'paper', bundle: 'dreamy', quantity: 1 },
    { type: 'book', variant: 'single', quantity: 3 },
  ],
  notes: 'By February please',
};

async function call(body, { key = 're_placeholder', status = 200, method = 'POST' } = {}) {
  const emails = [];
  const realFetch = globalThis.fetch;
  const previous = process.env.RESEND_API_KEY;
  if (key) process.env.RESEND_API_KEY = key; else delete process.env.RESEND_API_KEY;
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /api\.resend\.com\/emails/);
    emails.push(JSON.parse(init.body));
    return new Response(JSON.stringify(status === 200 ? { id: 'x' } : { name: 'boom', message: 'boom' }), {
      status, headers: { 'content-type': 'application/json' },
    });
  };
  const res = {
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
    setHeader() {},
  };
  try {
    await handler({ method, headers: {}, body }, res);
    return { res, emails };
  } finally {
    globalThis.fetch = realFetch;
    if (previous === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = previous;
  }
}

test('a request is emailed to support with replies going to the customer', async () => {
  const { res, emails } = await call(good);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true });
  assert.equal(emails.length, 1);
  const [email] = emails;
  assert.equal(email.to, 'support@sentimonotes.com');
  assert.equal(email.reply_to, 'Buyer@example.com');
  assert.equal(email.subject, 'Custom order request: Sam Rivera (Germany)');
  for (const text of ['Musterstr. 1', 'Berlin, 10115', 'Germany (DE)', '2-Pack × 2 (Pink, Black)', 'Dreamy Paper × 1', 'Memory Book × 3', 'By February please']) {
    assert.ok(email.html.includes(text), text);
    assert.ok(email.text.includes(text), text);
  }
});

test('prices come from the server config at the current date', () => {
  const items = good.items.map((item) => ({ ...item, price: 1 }));
  const at = (date) => validateCustomOrder({ ...good, items }, new Date(date)).request.subtotal_cents;
  assert.equal(at('2026-11-30T12:00:00-05:00'), 2 * 4999 + 999 + 3 * 499);
  assert.equal(at('2026-12-14T12:00:00-05:00'), 2 * 5999 + 999 + 3 * 499);
});

test('required fields, country, and products are checked', () => {
  const error = (change) => validateCustomOrder({ ...good, ...change }).error;
  const address = (change) => error({ address: { ...good.address, ...change } });
  assert.match(error({ name: ' ' }), /full name/);
  assert.match(error({ email: 'nope' }), /valid email/);
  assert.match(address({ line1: '' }), /street address/);
  assert.match(address({ city: '' }), /city/);
  for (const country of ['', 'ZZ', 'QQ', 'Germany', 42]) assert.match(address({ country }), /country/);
  assert.match(error({ address: null }), /street address/);
  assert.match(error({ items: [] }), /at least one product/);
  assert.match(error({ items: undefined }), /at least one product/);
  assert.match(error({ items: [{ type: 'paper', bundle: 'nope', quantity: 1 }] }), /Invalid/);
  assert.match(error({ notes: 'x'.repeat(2001) }), /2000 characters/);
  assert.equal(address({ country: 'MX' }), undefined);
});

test('customer text is escaped and cannot add lines to the subject', () => {
  const { request } = validateCustomOrder({ ...good, name: 'Eve\r\nBcc: a@b.c <b>', notes: '<img src=x>' });
  const email = buildCustomOrderEmail(request);
  assert.ok(!/[\r\n]/.test(email.subject));
  assert.ok(!email.html.includes('<img'));
  assert.ok(email.html.includes('&lt;img src=x&gt;'));
});

test('success is only reported once the email is accepted', async () => {
  assert.equal((await call(good, { key: null })).res.statusCode, 503);
  const rejected = await call(good, { status: 422 });
  assert.equal(rejected.res.statusCode, 502);
  assert.match(rejected.res.body.error, /support@sentimonotes\.com/);
});

test('the honeypot drops bots and only POST is allowed', async () => {
  const { res, emails } = await call({ ...good, website: 'spam.test' });
  assert.equal(res.statusCode, 200);
  assert.equal(emails.length, 0);
  assert.equal((await call(undefined, { method: 'GET' })).res.statusCode, 405);
});
