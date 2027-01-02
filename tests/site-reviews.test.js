import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { applyReviews, checkReviews, keepPurchaseMonths, PRODUCT_ID, toPublicReview } from '../scripts/reviews-html.js';

const read = async (path) => (await readFile(new URL(path, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
const page = await read('../public/index.html');
const published = JSON.parse(await read('../content/reviews.json'));

// Test fixtures only; these are not customer reviews.
const row = (over = {}) => ({
  id: 'secret-id', created_at: '2026-12-01T03:00:00Z', rating: 5, title: 'Fixture title', body: 'Fixture body',
  display_name: 'Fixture A.', email: 'private@example.com', order_number: 'SN-999', status: 'approved', verified_purchase: true, ...over,
});
const product = (html) => JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1])['@graph']
  .find((node) => node['@id'] === PRODUCT_ID);
const section = (html) => html.match(/<section id="reviews"[\s\S]*?<\/section>/)?.[0];
const text = (html) => html.replace(/<[^>]+>/g, '')
  .replace(/&(lt|gt|quot|#39|middot|amp);/g, (_, c) => ({ lt: '<', gt: '>', quot: '"', '#39': "'", middot: '·', amp: '&' }[c]));

function assertVisibleMatchesJsonLd(html, reviews) {
  const data = product(html);
  const visible = text(section(html));
  assert.equal(data.review.length, reviews.length);
  assert.equal(data.aggregateRating.reviewCount, reviews.length);
  assert.ok(visible.includes(`Average rating: ${data.aggregateRating.ratingValue} out of 5`));
  assert.equal((section(html).match(/<li /g) || []).length, reviews.length);
  for (const review of data.review) {
    for (const value of [review.author.name, review.name, review.reviewBody]) assert.ok(visible.includes(value), value);
    assert.ok(visible.includes(`${review.reviewRating.ratingValue}/5`));
    assert.ok(section(html).includes(`datetime="${review.datePublished}"`));
  }
}

test('the committed homepage matches content/reviews.json', () => {
  assert.equal(page, applyReviews(page, published), 'Run npm run reviews:build');
  if (published.length) assertVisibleMatchesJsonLd(page, published);
});

test('visible reviews and JSON-LD come out the same', () => {
  const reviews = [row(), row({ rating: 4, title: 'Second', body: 'Line one\nLine two' }), row({ rating: 4, verified_purchase: false })].map(toPublicReview);
  const html = applyReviews(page, reviews);
  assertVisibleMatchesJsonLd(html, reviews);
  assert.equal(product(html).aggregateRating.ratingValue, '4.3');
  assert.equal(section(html).match(/Verified purchase/g).length, 2);
  assert.match(section(html), /before January 3, 2027 earned a 15% thank-you code/);
  assert.equal(product(html).offers.length, product(page).offers.length);
  assert.equal(applyReviews(html, reviews), html);
});

test('an evening review keeps its US date', () => {
  assert.equal(toPublicReview(row()).date, '2026-11-30');
});

test('a purchase month is shown apart from the review date and survives a sync', () => {
  const review = { ...toPublicReview(row()), purchased: '2026-10' };
  const html = applyReviews(page, [review]);
  assert.match(text(section(html)), /Verified purchase, October 2026 · Reviewed November 2026/);
  assert.equal(product(html).review[0].datePublished, '2026-11-30');
  assert.deepEqual(keepPurchaseMonths([toPublicReview(row())], [review]), [review]);
});

test('private fields never reach the page', () => {
  const html = applyReviews(page, [toPublicReview(row())]);
  for (const secret of ['private@example.com', 'SN-999', 'secret-id']) assert.ok(!html.includes(secret));
  assert.throws(() => checkReviews([{ ...toPublicReview(row()), email: 'private@example.com' }]), /remove email/);
});

test('review text cannot inject markup or break the JSON-LD', () => {
  const reviews = [toPublicReview(row({ title: '$& <b>"hi"</b>', body: '</script><script>alert(1)</script>', display_name: "O'Neil & Co" }))];
  const html = applyReviews(page, reviews);
  assert.ok(!html.includes('<script>alert(1)'));
  assertVisibleMatchesJsonLd(html, reviews);
});

test('with no approved reviews there is no section and no rating markup', () => {
  const html = applyReviews(applyReviews(page, [toPublicReview(row())]), []);
  assert.equal(section(html), undefined);
  assert.equal(product(html).review, undefined);
  assert.equal(product(html).aggregateRating, undefined);
});
