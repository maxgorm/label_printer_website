import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const tracker = readFileSync(new URL('../public/assets/js/tracking.js', import.meta.url), 'utf8');

function runTracker(choice, search = '', cookies = '') {
  const storage = new Map([['sentimo_consent_v2', choice]]);
  const head = { appendChild() {} };
  const document = {
    currentScript: { hasAttribute: () => false }, readyState: 'complete', cookie: cookies, head,
    createElement: () => ({}), getElementsByTagName: () => [{ parentNode: { insertBefore() {} } }],
  };
  const window = { location: { search, pathname: '/', origin: 'https://www.sentimonotes.com' } };
  vm.runInNewContext(tracker, { window, document, navigator: {}, URLSearchParams, Date, Math,
    localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    setTimeout() {}, fetch() { throw new Error('Unexpected geo request'); },
  });
  return window;
}

test('consented click reference is available to checkout and landing view is measured', () => {
  const page = runTracker('granted', '?oppref=current-click', '__oppref=older-click');
  assert.equal(page.SentimoTrack.attribution().openai_oppref, 'current-click');
  assert.ok(page.oaiq.q.some(args => args[0] === 'measure' && args[1] === 'page_viewed'));
  assert.equal(runTracker('granted', '', '__oppref=stored-click').SentimoTrack.attribution().openai_oppref, 'stored-click');
});

test('denied consent does not expose click reference or load the pixel', () => {
  const page = runTracker('denied', '?oppref=click', '__oppref=click');
  assert.equal(page.SentimoTrack.attribution().consent, false);
  assert.equal(page.oaiq, undefined);
});
