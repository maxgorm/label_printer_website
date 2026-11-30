/**
 * Creates the Holiday Bundle's Stripe product and the HOLIDAY10 promotion code (10% off that
 * product only), then checks them. Safe to run again: it keeps what already exists.
 *
 *   npm run setup:holiday                                        test mode (.env.local key)
 *   npm run setup:holiday -- --live                              live mode (needs a live STRIPE_SECRET_KEY)
 *   npm run setup:holiday -- --ends=2026-12-31T23:59:59-05:00    set when HOLIDAY10 expires
 *
 * Stripe cannot change a promotion code's expiration later. Until the campaign end date is
 * decided, leave out --ends, then deactivate HOLIDAY10 in the Stripe Dashboard when it ends.
 * Run it for live mode after the site is deployed, so Stripe can load the product photo.
 */
import Stripe from 'stripe';
import PREORDER_CONFIG from '../api/_config.js';
import { ensureBundleProduct, findHolidayPromotion, isBundleOnlyCoupon } from '../api/_bundle.js';

const holiday = PREORDER_CONFIG.products.holiday;
const promo = PREORDER_CONFIG.holiday_promo;
const key = process.env.STRIPE_SECRET_KEY?.trim();
const live = process.argv.includes('--live');
const ends = process.argv.find((arg) => arg.startsWith('--ends='))?.slice('--ends='.length);

function stop(message) {
  console.error(message);
  process.exit(1);
}

if (!key) stop('Set STRIPE_SECRET_KEY first.');
if (/^(sk|rk)_live/.test(key) !== live) {
  stop(live ? 'You passed --live, but STRIPE_SECRET_KEY is not a live key.' : 'This is a LIVE Stripe key. Add --live to use it.');
}
const expiresAt = ends ? Math.floor(new Date(ends).getTime() / 1000) : undefined;
if (ends && !(expiresAt > Date.now() / 1000)) stop('--ends must be a future date with a timezone, like 2026-12-31T23:59:59-05:00.');

const stripe = new Stripe(key);

await ensureBundleProduct(stripe);
await stripe.products.update(holiday.stripe_product_id, {
  active: true,
  name: holiday.name,
  description: holiday.description,
  images: [holiday.image],
  tax_code: PREORDER_CONFIG.product_tax_code,
});
console.log(`Product ready: ${holiday.stripe_product_id}`);

let coupon;
try {
  coupon = await stripe.coupons.retrieve(promo.coupon_id, { expand: ['applies_to'] });
} catch (err) {
  if (err.code !== 'resource_missing') throw err;
  await stripe.coupons.create({
    id: promo.coupon_id,
    name: 'Holiday Bundle 10% off',
    percent_off: promo.percent_off,
    duration: 'once',
    applies_to: { products: [holiday.stripe_product_id] },
  });
  coupon = await stripe.coupons.retrieve(promo.coupon_id, { expand: ['applies_to'] });
}
if (!isBundleOnlyCoupon(coupon)) {
  stop(`Coupon ${promo.coupon_id} is not ${promo.percent_off}% off ${holiday.stripe_product_id} only. Fix it in Stripe, then run this again.`);
}
console.log(`Coupon ready: ${promo.percent_off}% off ${holiday.name} only`);

const { data: [existing] } = await stripe.promotionCodes.list({ code: promo.code, active: true, limit: 1 });
if (!existing) {
  await stripe.promotionCodes.create({
    coupon: promo.coupon_id,
    code: promo.code,
    ...(expiresAt ? { expires_at: expiresAt } : {}),
  });
} else if (expiresAt && existing.expires_at !== expiresAt) {
  stop(`${promo.code} already exists and Stripe cannot change its expiration. Deactivate it in Stripe, then run this again.`);
}

const promotion = await findHolidayPromotion(stripe);
if (!promotion) stop(`${promo.code} exists but is not limited to the Holiday Bundle. Deactivate it in Stripe, then run this again.`);
const expiry = promotion.expires_at ? `expires ${new Date(promotion.expires_at * 1000).toISOString()}` : 'no expiration date';
console.log(`Promotion code ready: ${promotion.code} (${live ? 'LIVE' : 'test'} mode, ${expiry})`);
