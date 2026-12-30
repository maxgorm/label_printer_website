import { createClient } from '@supabase/supabase-js';
import PREORDER_CONFIG from './_config.js';
import { bookCountFor } from './_books.js';
import { rollCountsFor, rollsPerPack } from './_paper.js';

// The Holiday Bundle: its contents, stock, Stripe product, and HOLIDAY10.
const HOLIDAY = PREORDER_CONFIG.products.holiday;
const PROMO = PREORDER_CONFIG.holiday_promo;

/** Number of Holiday Bundles in the printer lines. */
export function bundleCountFor(printers) {
  return printers.filter((line) => line.product === 'holiday').reduce((sum, line) => sum + line.quantity, 0);
}

/** Add up { key: count } maps, e.g. the accessories bought separately and those in a bundle. */
export function addCounts(...maps) {
  const total = {};
  for (const map of maps) {
    for (const [key, count] of Object.entries(map)) total[key] = (total[key] || 0) + count;
  }
  return total;
}

const times = (map, count) => Object.fromEntries(Object.entries(map).map(([key, n]) => [key, n * count]));

/** Accessories included in `count` bundles: { paper: { classic: n }, books: { duo: n } }. */
export function includedInBundles(count, contents = HOLIDAY.includes) {
  return count > 0
    ? { paper: times(contents.paper, count), books: times(contents.books, count) }
    : { paper: {}, books: {} };
}

/**
 * Contents of one bundle as sold. Checkout saves them on the session, so a later config
 * change cannot alter an order that is already being paid for.
 */
export function parseBundleContents(metadata = {}) {
  if (!metadata.bundle_contents) return HOLIDAY.includes;
  let parsed;
  try {
    parsed = JSON.parse(metadata.bundle_contents);
  } catch {
    throw new Error('Checkout session has invalid bundle metadata');
  }
  const valid = (map, known) => map && typeof map === 'object' && !Array.isArray(map) &&
    Object.entries(map).every(([key, n]) => Object.hasOwn(known, key) && Number.isInteger(n) && n > 0);
  if (!valid(parsed?.paper, PREORDER_CONFIG.paper_bundles) || !valid(parsed?.books, PREORDER_CONFIG.memory_books)) {
    throw new Error('Checkout session has invalid bundle metadata');
  }
  return { paper: parsed.paper, books: parsed.books };
}

/** e.g. "1 × Classic Pack (3 rolls each), 1 × Dreamy Pack (5 rolls each), 2 × Memory Books". */
export function describeIncluded({ paper, books }) {
  const parts = Object.entries(paper).map(([key, packs]) =>
    `${packs} × ${PREORDER_CONFIG.paper_bundles[key].label} Pack (${rollsPerPack(key)} rolls each)`);
  const bookCount = bookCountFor(books);
  if (bookCount) parts.push(`${bookCount} × Memory Book${bookCount === 1 ? '' : 's'}`);
  return parts.join(', ');
}

// ===================== STOCK =====================
/**
 * Sellable stock for every product (also what the site shows as out of stock): { printers, rolls, books }. Null without Supabase
 * or when a lookup fails, so (like the paper and book checks) an outage never blocks sales.
 */
export async function readBundleStock() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  try {
    const supabase = createClient(process.env.SUPABASE_URL.trim(), process.env.SUPABASE_SERVICE_ROLE_KEY.trim());
    const [printers, rolls, books] = await Promise.all([
      supabase.from('inventory_stock').select('color, available_to_sell'),
      supabase.from('paper_stock').select('color, available_to_sell'),
      supabase.from('book_stock').select('available_to_sell').maybeSingle(),
    ]);
    const error = printers.error || rolls.error || books.error;
    if (error) throw error;
    const byColor = ({ data }) => Object.fromEntries((data || []).map((row) => [row.color, row.available_to_sell]));
    return { printers: byColor(printers), rolls: byColor(rolls), books: books.data?.available_to_sell ?? 0 };
  } catch (err) {
    console.error('Stock check failed; treating everything as in stock:', err.message || err);
    return null;
  }
}

/**
 * Why these units cannot be filled from `stock`, or null when they can. `needs` is
 * { printers: { color: n }, paper: { bundle: packs }, books: { variant: units } }.
 */
export function bundleShortage(stock, { printers = {}, paper = {}, books = {} }) {
  const heldBack = (color) => PREORDER_CONFIG.sold_out_colors.includes(color);
  for (const [color, count] of Object.entries(printers)) {
    if (heldBack(color) || (stock && (stock.printers[color] ?? 0) < count)) {
      return `there are not enough ${PREORDER_CONFIG.color_labels[color]} printers in stock`;
    }
  }
  if (!stock) return null;
  for (const [color, count] of Object.entries(rollCountsFor(paper))) {
    if ((stock.rolls[color] ?? 0) < count) return 'there is not enough sticker paper in stock';
  }
  return stock.books < bookCountFor(books) ? 'there are not enough Memory Books in stock' : null;
}

// ===================== STRIPE =====================
/** Create the bundle's Stripe product if it does not exist yet. Safe to repeat. */
export async function ensureBundleProduct(stripe) {
  try {
    return await stripe.products.create({
      id: HOLIDAY.stripe_product_id,
      name: HOLIDAY.name,
      description: HOLIDAY.description,
      images: [HOLIDAY.image],
      tax_code: PREORDER_CONFIG.product_tax_code,
      metadata: { slug: HOLIDAY.slug },
    });
  } catch (err) {
    if (err.code !== 'resource_already_exists') throw err;
    return stripe.products.retrieve(HOLIDAY.stripe_product_id);
  }
}

/** True when a coupon is exactly 10% off, limited to the bundle's Stripe product. */
export function isBundleOnlyCoupon(coupon) {
  const products = coupon?.applies_to?.products || [];
  return coupon?.percent_off === PROMO.percent_off && products.length === 1 &&
    products[0] === HOLIDAY.stripe_product_id;
}

/**
 * The active HOLIDAY10 promotion code, or null when it is missing, expired, or its coupon is
 * not limited to the bundle. A misconfigured code is never applied automatically.
 */
export async function findHolidayPromotion(stripe) {
  const { data } = await stripe.promotionCodes.list({
    code: PROMO.code, active: true, limit: 1, expand: ['data.coupon.applies_to'],
  });
  const promotion = data[0];
  if (!promotion) return null;
  if (!isBundleOnlyCoupon(promotion.coupon)) {
    console.error(`${PROMO.code} is not limited to the Holiday Bundle in Stripe; not applying it`);
    return null;
  }
  return promotion;
}
