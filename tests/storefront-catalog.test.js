import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import PREORDER_CONFIG, { isProductOnSale, printerPriceCents } from '../api/_config.js';

// cart.js keeps its own copy of the prices and end dates. These run it at different moments and
// compare what shoppers see with what checkout charges.
const source = readFileSync(new URL('../public/assets/js/cart.js', import.meta.url), 'utf8');

function catalogAt(when) {
  const now = new Date(when).getTime();
  class FakeDate extends Date { static now() { return now; } }
  const window = { addEventListener() {}, location: { hash: '', hostname: 'test' } };
  const element = () => ({ setAttribute() {} });
  vm.runInNewContext(source, {
    window, Date: FakeDate, localStorage: { getItem: () => null, setItem() {} },
    fetch: async () => ({ ok: false }),
    document: { getElementById: () => null, querySelectorAll: () => [], addEventListener() {}, createElement: element },
  });
  return window.SentimoCart.catalog;
}

for (const when of ['2026-12-29T12:00:00-05:00', '2026-12-31T23:59:59-05:00', '2027-01-01T00:00:00-05:00', '2027-02-01T00:00:00-05:00']) {
  test(`the site and checkout agree on prices and the Holiday Bundle at ${when}`, () => {
    const catalog = catalogAt(when);
    for (const [key, product] of Object.entries(PREORDER_CONFIG.products)) {
      const onSale = isProductOnSale(product, new Date(when));
      assert.equal(Boolean(catalog.products[key]), onSale, key);
      if (onSale) assert.equal(catalog.products[key].priceCents, printerPriceCents(product, new Date(when)), key);
    }
    const sale = new Date(when) < new Date(PREORDER_CONFIG.sale_ends_at);
    assert.equal(catalog.saleEndsLabel, sale ? 'Dec 31' : '');
    assert.equal(catalog.products.duo.originalCents, sale ? 6999 : null);
    assert.equal(catalog.products.single.originalCents, sale ? 3999 : null);
  });
}
