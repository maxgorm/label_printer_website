import assert from 'node:assert/strict';
import { after, before, mock, test } from 'node:test';
import Stripe from 'stripe';
import availabilityHandler from '../api/bundle-availability.js';
import checkoutHandler from '../api/create-checkout.js';
import webhookHandler from '../api/webhook.js';
import PREORDER_CONFIG from '../api/_config.js';
import { contentsFromMetadata } from '../api/_meta.js';
import { parseBundleContents } from '../api/_bundle.js';

// The Holiday Bundle: a $20.00 duo upgrade sold as one $79.99 package through December 31, plus
// HOLIDAY10. Stripe, Supabase, and Resend are faked; nothing leaves the process.
const DECEMBER = new Date('2026-12-05T12:00:00-05:00').getTime();
before(() => mock.timers.enable({ apis: ['Date'], now: DECEMBER }));
after(() => mock.timers.reset());

const ENDS_AT = PREORDER_CONFIG.products.holiday.ends_at;
// These tests cover every color, whatever is held back on the live site today.
PREORDER_CONFIG.sold_out_colors = [];
const COLORS = ['pink', 'white', 'black'];
const bundle = (colors = ['pink', 'white'], quantity = 1) => ({ type: 'printer', product: 'holiday', colors, quantity });
const goodPromotion = {
  id: 'promo_holiday', code: 'HOLIDAY10', active: true,
  coupon: { percent_off: 10, applies_to: { products: ['sentimo_holiday_bundle'] } },
};

/** `respond` returns the response body, or { status, body } for an error. */
function fakeStripe(respond) {
  const originalPrep = Stripe.prototype._prepResources;
  return mock.method(Stripe.prototype, '_prepResources', function () {
    this._setApiField('httpClient', {
      getClientName: () => 'bundle-test',
      async makeRequest(host, port, path, verb, headers, data) {
        const result = respond({ path, verb, params: new URLSearchParams(data) });
        return {
          getStatusCode: () => result.status || 200,
          getHeaders: () => ({}),
          getRawResponse: () => ({}),
          toJSON: async () => (result.status ? result.body : result),
        };
      },
    });
    originalPrep.call(this);
  });
}

function withEnv(env) {
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  return () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  };
}

const fakeRes = () => ({
  headers: {},
  setHeader(key, value) { this.headers[key] = value; },
  status(code) { this.statusCode = code; return this; },
  json(value) { this.body = value; return this; },
});

const plenty = { printers: { pink: 50, white: 50, black: 50 }, rolls: { white: 99, lavender: 99, yellow: 99, pink: 99, blue: 99 }, books: 99 };

/** Run `fn` with Supabase stock views that return `stock`. */
async function withStock(stock, fn) {
  const realFetch = globalThis.fetch;
  const rows = (map) => Object.entries(map).map(([color, available_to_sell]) => ({ color, available_to_sell }));
  globalThis.fetch = async (input) => {
    const url = String(input?.url || input);
    const json = (body) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    if (url.includes('/inventory_stock')) return json(rows(stock.printers));
    if (url.includes('/paper_stock')) return json(rows(stock.rolls));
    if (url.includes('/book_stock')) return json([{ available_to_sell: stock.books }]);
    throw new Error(`Unexpected fetch ${url}`);
  };
  const restore = withEnv({ SUPABASE_URL: 'https://fake.supabase.test', SUPABASE_SERVICE_ROLE_KEY: 'service-role-placeholder' });
  try {
    return await fn();
  } finally {
    globalThis.fetch = realFetch;
    restore();
  }
}

async function checkout(body, { promotions = [goodPromotion], onSession } = {}) {
  const requests = [];
  const prep = fakeStripe((request) => {
    requests.push(request);
    if (request.path.startsWith('/v1/promotion_codes')) return { object: 'list', data: promotions };
    if (request.path === '/v1/products') return { id: 'sentimo_holiday_bundle' };
    return onSession?.(requests) || { id: 'cs_test_bundle', url: 'https://checkout.stripe.com/bundle' };
  });
  const restore = withEnv({ STRIPE_SECRET_KEY: 'sk_test_placeholder' });
  const res = fakeRes();
  const logged = mock.method(console, 'error', () => {});
  try {
    await checkoutHandler({ method: 'POST', body, headers: { host: 'sentimonotes.com' } }, res);
    const sessions = requests.filter((request) => request.path === '/v1/checkout/sessions');
    return { res, requests, sessions, params: sessions.at(-1)?.params };
  } finally {
    logged.mock.restore();
    prep.mock.restore();
    restore();
  }
}

// ===================== pricing =====================
test('the bundle costs the duo price plus $20, saving $4.97 and $14.97', () => {
  const { products, paper_bundles: paper, memory_books: books } = PREORDER_CONFIG;
  const accessories = paper.classic.price_cents + paper.dreamy.price_cents + books.duo.price_cents;
  const total = products.holiday.unit_price_cents;
  assert.equal(total - products.duo.unit_price_cents, 2000);
  assert.equal(products.holiday.next_price_cents - products.duo.next_price_cents, 2000);
  assert.equal(accessories, 2497);
  assert.equal(accessories - 2000, 497);
  assert.equal(products.duo.regular_price_cents + accessories - total, 1497);
  assert.equal(total - Math.round(total / 10), 7199);
});

test('the bundle is $79.99 through December 31 and cannot be bought from January 1', async () => {
  try {
    mock.timers.setTime(new Date('2026-12-31T23:59:59-05:00').getTime());
    const before = await checkout({ items: [bundle()] });
    assert.equal(before.res.statusCode, 200);
    assert.equal(before.params.get('line_items[0][price_data][unit_amount]'), '7999');
    assert.equal(before.params.get('metadata[unit_price_cents]'), '7999');
    mock.timers.setTime(new Date('2027-01-01T00:00:00-05:00').getTime());
    const ended = await checkout({ items: [bundle()] });
    assert.equal(ended.res.statusCode, 400);
    assert.match(ended.res.body.error, /Holiday Bundle has ended/);
    assert.equal(ended.requests.length, 0);
  } finally {
    mock.timers.setTime(DECEMBER);
  }
});

// ===================== checkout =====================
for (const first of COLORS) {
  for (const second of COLORS) {
    test(`a ${first} + ${second} bundle replaces the duo line and keeps its colors`, async () => {
      const { res, params } = await checkout({ items: [bundle([first, second])] });
      assert.equal(res.statusCode, 200, JSON.stringify(res.body));
      assert.equal(params.get('line_items[0][price_data][product]'), 'sentimo_holiday_bundle');
      assert.equal(params.get('line_items[0][price_data][product_data][name]'), null);
      assert.equal(params.get('line_items[0][price_data][unit_amount]'), '7999');
      assert.equal(params.get('line_items[1][quantity]'), null);
      assert.deepEqual(JSON.parse(params.get('metadata[printer_items]')), [['holiday', [first, second], 1]]);
      const label = (color) => PREORDER_CONFIG.color_labels[color];
      assert.ok(params.get('custom_text[submit][message]').includes(`${label(first)} + ${label(second)}`));
    });
  }
}

test('a bundle sends its contents as bundle metadata, not as purchased paper and books', async () => {
  const { res, params } = await checkout({ items: [bundle()] });
  assert.equal(params.get('metadata[product_key]'), 'holiday');
  assert.equal(params.get('metadata[product_slug]'), 'sentimo-holiday-bundle');
  assert.equal(params.get('metadata[unit_price_cents]'), '7999');
  assert.equal(params.get('metadata[printer_count]'), '2');
  assert.equal(params.get('metadata[bundle_count]'), '1');
  assert.deepEqual(JSON.parse(params.get('metadata[bundle_contents]')), { paper: { classic: 1, dreamy: 1 }, books: { duo: 1 } });
  assert.equal(params.get('metadata[paper_bundles]'), null);
  assert.equal(params.get('metadata[memory_books]'), null);
  // Without the campaign link, the shopper can type a code at Stripe.
  assert.equal(params.get('allow_promotion_codes'), 'true');
  assert.equal(params.get('discounts[0][promotion_code]'), null);
  assert.deepEqual(res.body.tracking.contents, [{ id: 'sentimo-holiday-bundle', quantity: 1 }]);
  assert.equal(res.body.tracking.value, 79.99);
});

test('extras and other printers stay separate lines on their own products', async () => {
  const { params } = await checkout({ items: [
    bundle(['black', 'black'], 2),
    { type: 'printer', product: 'duo', colors: ['pink', 'white'], quantity: 1 },
    { type: 'paper', bundle: 'classic', quantity: 1 },
    { type: 'book', variant: 'single', quantity: 1 },
  ] });
  const line = (i) => [params.get(`line_items[${i}][price_data][product]`),
    params.get(`line_items[${i}][price_data][unit_amount]`), params.get(`line_items[${i}][quantity]`)];
  assert.deepEqual([0, 1, 2, 3].map(line), [
    ['sentimo_holiday_bundle', '7999', '2'], [null, '5999', '1'], [null, '699', '1'], [null, '499', '1'],
  ]);
  assert.equal(params.get('metadata[product_key]'), 'mixed');
  assert.equal(params.get('metadata[bundle_count]'), '2');
  assert.deepEqual(JSON.parse(params.get('metadata[paper_bundles]')), { classic: 1 });
});

test('client prices, totals, and discounts are ignored', async () => {
  const { params } = await checkout({
    items: [{ ...bundle(), price: 1, unit_amount: 1 }], total: 1, discount: 7000, discounts: [{ coupon: 'free' }],
  });
  assert.equal(params.get('line_items[0][price_data][unit_amount]'), '7999');
  assert.equal(params.get('discounts[0][coupon]'), null);
});

test('checkout creates a missing Stripe product once and retries', async () => {
  const { res, requests, sessions } = await checkout({ items: [bundle()] }, {
    onSession: (all) => (all.some((request) => request.path === '/v1/products') ? null : {
      status: 400,
      body: { error: {
        type: 'invalid_request_error', code: 'resource_missing',
        param: 'line_items[0][price_data][product]', message: "No such product: 'sentimo_holiday_bundle'",
      } },
    }),
  });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(sessions.length, 2);
  assert.equal(requests.find((request) => request.path === '/v1/products').params.get('id'), 'sentimo_holiday_bundle');
});

// ===================== HOLIDAY10 =====================
test('a campaign link applies HOLIDAY10 in place of the code field, so codes cannot stack', async () => {
  const { res, params } = await checkout({ items: [bundle()], promo_code: 'HOLIDAY10' });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(params.get('discounts[0][promotion_code]'), 'promo_holiday');
  assert.equal(params.get('allow_promotion_codes'), null);
});

test('HOLIDAY10 is rejected without a bundle, and other codes are never applied automatically', async () => {
  const carts = [
    [{ type: 'printer', product: 'duo', colors: ['pink', 'white'], quantity: 1 }],
    [{ type: 'printer', product: 'single', colors: ['pink'], quantity: 1 }],
    [{ type: 'printer', product: 'duo', colors: ['pink', 'white'], quantity: 1 },
      { type: 'paper', bundle: 'classic', quantity: 1 }, { type: 'paper', bundle: 'dreamy', quantity: 1 },
      { type: 'book', variant: 'duo', quantity: 1 }],
  ];
  for (const items of carts) {
    const { res, requests } = await checkout({ items, promo_code: 'HOLIDAY10' });
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, 'promo_unavailable');
    assert.equal(requests.length, 0);
  }
  for (const promo_code of ['SPREADLOVE15', { $ne: 1 }, ['HOLIDAY10']]) {
    assert.equal((await checkout({ items: [bundle()], promo_code })).res.statusCode, 400);
  }
});

test('an expired or unrestricted HOLIDAY10 is never applied and never becomes a full-price checkout', async () => {
  const badCoupons = [
    { percent_off: 10 },
    { percent_off: 10, applies_to: { products: ['sentimo_holiday_bundle', 'prod_other'] } },
    { amount_off: 1000, applies_to: { products: ['sentimo_holiday_bundle'] } },
  ];
  for (const promotions of [[], ...badCoupons.map((coupon) => [{ ...goodPromotion, coupon }])]) {
    const { res, sessions } = await checkout({ items: [bundle()], promo_code: 'HOLIDAY10' }, { promotions });
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, 'promo_unavailable');
    assert.equal(sessions.length, 0);
  }
});

// ===================== stock =====================
test('checkout counts bundle contents and extras against the same stock', async () => {
  // Two bundles need 8 white rolls; an extra Classic Pack makes 11.
  const items = [bundle(['pink', 'white'], 2), { type: 'paper', bundle: 'classic', quantity: 1 }];
  const rolls = { ...plenty.rolls, white: 10 };
  await withStock({ ...plenty, rolls }, async () => {
    const short = await checkout({ items });
    assert.equal(short.res.statusCode, 409);
    assert.match(short.res.body.error, /sticker paper/);
    assert.equal((await checkout({ items: [items[0]] })).res.statusCode, 200);
  });
  await withStock({ ...plenty, rolls: { ...rolls, white: 11 } }, async () => {
    assert.equal((await checkout({ items })).res.statusCode, 200);
  });
  await withStock({ ...plenty, books: 3 }, async () => {
    assert.match((await checkout({ items: [items[0]] })).res.body.error, /Memory Books/);
  });
  await withStock({ ...plenty, printers: { pink: 5, white: 5, black: 1 } }, async () => {
    assert.match((await checkout({ items: [bundle(['black', 'black'])] })).res.body.error, /Black printers/);
    assert.equal((await checkout({ items: [bundle(['black', 'pink'])] })).res.statusCode, 200);
  });
});

test('a sold-out printer color stops any order for it, and other colors still sell', async () => {
  const single = (color, quantity = 1) => ({ items: [{ type: 'printer', product: 'single', colors: [color], quantity }] });
  await withStock({ ...plenty, printers: { pink: 50, white: 1, black: 0 } }, async () => {
    const black = await checkout(single('black'));
    assert.equal(black.res.statusCode, 409);
    assert.equal(black.res.body.code, 'out_of_stock');
    assert.equal(black.res.body.error, 'Black printers are out of stock right now. Please choose another color.');
    assert.equal(black.sessions.length, 0);
    const white = await checkout(single('white', 2));
    assert.match(white.res.body.error, /enough white printers/);
    assert.equal((await checkout(single('white'))).res.statusCode, 200);
    assert.equal((await checkout(single('pink'))).res.statusCode, 200);
  });
});

test('a color held back in the config is out of stock whatever the counts say, or without them', async () => {
  const verify = async () => {
    const res = fakeRes();
    await availabilityHandler({ method: 'GET' }, res);
    assert.deepEqual(res.body.printers, { pink: 2, white: 2, black: 0 });
    for (const [product, colors] of [['single', ['black']], ['duo', ['pink', 'black']], ['holiday', ['pink', 'black']]]) {
      const { res: blocked, sessions } = await checkout({ items: [{ type: 'printer', product, colors, quantity: 1 }] });
      assert.equal(blocked.statusCode, 409, product);
      assert.equal(blocked.body.code, 'out_of_stock');
      assert.equal(sessions.length, 0);
    }
    assert.equal((await checkout({ items: [bundle(['pink', 'white'])] })).res.statusCode, 200);
  };
  PREORDER_CONFIG.sold_out_colors = ['black'];
  try {
    await verify();
    await withStock(plenty, verify);
  } finally {
    PREORDER_CONFIG.sold_out_colors = [];
  }
});

test('bundle availability explains a missing component and hides real stock levels', async () => {
  const check = async () => {
    const res = fakeRes();
    await availabilityHandler({ method: 'GET' }, res);
    return res.body;
  };
  await withStock({ ...plenty, printers: { pink: 50, white: 1, black: -3 } }, async () => {
    assert.deepEqual(await check(), { available: true, reason: null, printers: { pink: 2, white: 1, black: 0 }, paper: { classic: true, dreamy: true }, books: 2 });
  });
  await withStock({ ...plenty, rolls: { ...plenty.rolls, lavender: 0 } }, async () => {
    const body = await check();
    assert.equal(body.available, false);
    assert.match(body.reason, /sticker paper/);
    assert.deepEqual(body.paper, { classic: true, dreamy: false });
  });
  try {
    PREORDER_CONFIG.products.holiday.ends_at = '2026-12-01T00:00:00-05:00';
    const ended = await check();
    assert.equal(ended.available, false);
    // The rest of the site still needs stock after the bundle is gone.
    assert.deepEqual([ended.printers, ended.paper, ended.books], [{ pink: 2, white: 2, black: 2 }, { classic: true, dreamy: true }, 2]);
  } finally {
    PREORDER_CONFIG.products.holiday.ends_at = ENDS_AT;
  }
});

// ===================== webhook =====================
/** Delivers `session` to the webhook `deliveries` times and returns the saved rows and emails. */
async function runWebhook(session, { deliveries = 1, missingColumns = [] } = {}) {
  const secret = 'whsec_test_secret';
  const inserts = [];
  const emails = [];
  const prep = fakeStripe(({ path }) => (path.startsWith('/v1/promotion_codes/')
    ? { id: 'promo_holiday', code: 'HOLIDAY10' } : structuredClone(session)));
  const realFetch = globalThis.fetch;
  let emailed = null;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input?.url || input);
    const method = (init.method || 'GET').toUpperCase();
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.includes('api.resend.com')) { emails.push(JSON.parse(init.body)); return json({ id: 'email_test' }); }
    if (!url.includes('/rest/v1/preorders')) throw new Error(`Unexpected fetch ${method} ${url}`);
    if (method === 'POST') {
      const row = JSON.parse(init.body);
      const missing = missingColumns.find((column) => column in row);
      if (missing) return json({ code: 'PGRST204', message: `Could not find the '${missing}' column of 'preorders'` }, 400);
      inserts.push(row);
      return new Response(null, { status: 201 });
    }
    if (method === 'PATCH') { emailed = '2026-12-05'; return new Response(null, { status: 204 }); }
    const row = inserts.length ? { id: 'order-uuid', order_number: '00050', confirmation_email_sent_at: emailed } : null;
    if ((new Headers(init.headers).get('accept') || '').includes('vnd.pgrst.object')) {
      return row ? json(row) : json({ message: 'not found' }, 406);
    }
    return json(row ? [row] : []);
  };
  const restore = withEnv({
    STRIPE_SECRET_KEY: 'sk_test_placeholder', STRIPE_WEBHOOK_SECRET: secret,
    SUPABASE_URL: 'https://fake.supabase.test', SUPABASE_SERVICE_ROLE_KEY: 'service-role-placeholder',
    RESEND_API_KEY: 're_placeholder',
  });
  const logged = mock.method(console, 'error', () => {});
  const payload = JSON.stringify({
    id: 'evt_bundle', object: 'event', type: 'checkout.session.completed', data: { object: { id: session.id } },
  });
  const statuses = [];
  try {
    for (let i = 0; i < deliveries; i += 1) {
      const req = (async function* () { yield Buffer.from(payload); })();
      req.method = 'POST';
      req.headers = { 'stripe-signature': new Stripe('sk_test_x').webhooks.generateTestHeaderString({ payload, secret }) };
      const res = fakeRes();
      await webhookHandler(req, res);
      statuses.push(res.statusCode);
    }
    return { statuses, inserts, emails };
  } finally {
    logged.mock.restore();
    globalThis.fetch = realFetch;
    prep.mock.restore();
    restore();
  }
}

/** A paid session with exactly the metadata checkout would have created for `items`. */
async function paidSession(items, overrides = {}) {
  const { params } = await checkout({ items });
  const metadata = {};
  for (const [key, value] of params) {
    const match = key.match(/^metadata\[(\w+)\]$/);
    if (match) metadata[match[1]] = value;
  }
  return {
    id: 'cs_test_bundle', object: 'checkout.session', payment_status: 'paid', payment_intent: 'pi_bundle',
    customer: null, created: 1796500000, currency: 'usd', amount_subtotal: 7999, amount_total: 7199,
    total_details: { amount_shipping: 0, amount_discount: 800 },
    discounts: [{ coupon: null, promotion_code: 'promo_holiday' }],
    customer_details: { email: 'buyer@example.com', name: 'Test Buyer' },
    shipping_details: { name: 'Test Buyer', address: { line1: '1 Main St', city: 'Ann Arbor', state: 'MI', postal_code: '48104', country: 'US' } },
    metadata, ...overrides,
  };
}

const bundleLine = {
  type: 'printer', product: 'holiday', slug: 'sentimo-holiday-bundle', colors: ['pink', 'white'], quantity: 1,
  includes: { paper: { classic: 1, dreamy: 1 }, books: { duo: 1 } },
};

test('a paid bundle saves one line, each physical item once, and the Stripe discount, even when retried', async () => {
  const { statuses, inserts, emails } = await runWebhook(await paidSession([bundle()]), { deliveries: 3 });
  assert.deepEqual(statuses, [200, 200, 200]);
  assert.equal(inserts.length, 1);
  assert.equal(emails.length, 1);
  const [row] = inserts;
  assert.equal(row.product_slug, 'sentimo-holiday-bundle');
  assert.equal(row.unit_price, 7999);
  assert.deepEqual(row.color_counts, { pink: 1, white: 1 });
  assert.deepEqual(row.paper_bundles, { classic: 1, dreamy: 1 });
  assert.deepEqual(row.roll_counts, { white: 4, lavender: 1, yellow: 1, pink: 1, blue: 1 });
  assert.deepEqual(row.memory_books, { duo: 1 });
  assert.equal(row.memory_book_count, 2);
  assert.deepEqual(row.cart_items, [bundleLine]);
  assert.deepEqual(row.package_counts, { holiday: 1 });
  assert.deepEqual([row.subtotal_amount, row.discount_amount, row.total_amount, row.promotion_code], [7999, 800, 7199, 'HOLIDAY10']);
  assert.match(row.notes, /1 × Classic Pack \(3 rolls each\), 1 × Dreamy Pack \(5 rolls each\), 2 × Memory Books/);
  assert.match(emails[0].html, /-\$8\.00 \(HOLIDAY10\)/);
});

test('multiple bundles and extras add up once in a mixed order', async () => {
  const session = await paidSession([
    bundle(['pink', 'white'], 2),
    { type: 'printer', product: 'single', colors: ['black'], quantity: 1 },
    { type: 'paper', bundle: 'classic', quantity: 1 },
    { type: 'book', variant: 'single', quantity: 1 },
  ], { total_details: { amount_shipping: 0, amount_discount: 0 }, discounts: [] });
  const { inserts: [row] } = await runWebhook(session);
  assert.equal(row.product_slug, 'sentimo-mixed');
  assert.deepEqual(row.color_counts, { pink: 2, white: 2, black: 1 });
  assert.deepEqual(row.paper_bundles, { classic: 3, dreamy: 2 });
  assert.equal(Object.values(row.roll_counts).reduce((a, b) => a + b), 2 * 8 + 3);
  assert.deepEqual(row.memory_books, { single: 1, duo: 2 });
  assert.equal(row.memory_book_count, 5);
  assert.deepEqual(row.package_counts, { holiday: 2, single: 1 });
  assert.deepEqual(row.cart_items.map((item) => [item.type, item.quantity]), [['printer', 2], ['printer', 1], ['paper', 1], ['book', 1]]);
  assert.equal(row.promotion_code, null);
});

test('an unpaid session saves nothing', async () => {
  const { statuses, inserts } = await runWebhook(await paidSession([bundle()], { payment_status: 'unpaid' }));
  assert.deepEqual(statuses, [200]);
  assert.equal(inserts.length, 0);
});

test('a bundle order still saves before migration_011, with its contents and discount in the notes', async () => {
  const missingColumns = ['cart_items', 'package_counts', 'subtotal_amount', 'discount_amount', 'promotion_code'];
  const { statuses, inserts: [row] } = await runWebhook(await paidSession([bundle()]), { missingColumns });
  assert.deepEqual(statuses, [200]);
  assert.equal(row.memory_book_count, 2);
  assert.ok(missingColumns.every((column) => !(column in row)));
  assert.match(row.notes, /Discount: HOLIDAY10, \$8\.00/);
});

test('a bundle paid after it was retired still records', async () => {
  const session = await paidSession([bundle()]);
  PREORDER_CONFIG.products.holiday.ends_at = '2026-12-02T00:00:00-05:00';
  try {
    const { statuses, inserts } = await runWebhook(session);
    assert.deepEqual(statuses, [200]);
    assert.deepEqual(inserts[0].cart_items, [bundleLine]);
  } finally {
    PREORDER_CONFIG.products.holiday.ends_at = ENDS_AT;
  }
});

test('bundle metadata is validated, and Meta counts the bundle once', () => {
  for (const bad of ['nope', '{}', '{"paper":{"fake":1},"books":{}}', '{"paper":{"classic":-1},"books":{}}', '{"paper":[],"books":{}}']) {
    assert.throws(() => parseBundleContents({ bundle_contents: bad }), bad);
  }
  assert.deepEqual(contentsFromMetadata({
    product_key: 'mixed', printer_items: '[["holiday",["pink","white"],2],["single",["black"],1]]',
    bundle_contents: '{"paper":{"classic":1,"dreamy":1},"books":{"duo":1}}',
  }), [{ id: 'sentimo-holiday-bundle', quantity: 2 }, { id: 'sentimo-single', quantity: 1 }]);
});
