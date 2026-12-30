import inventoryAlert from './_inventory-alert.js';
import PREORDER_CONFIG, { isProductOnSale } from './_config.js';
import { bundleShortage, includedInBundles, readBundleStock } from './_bundle.js';

// Most units of anything this endpoint reports, so real stock levels are never exposed.
const CAP = 2;
const capped = (count) => Math.max(0, Math.min(CAP, count ?? 0));

/**
 * What the site can sell right now, so it can gray out what has run out:
 *   printers: { color: 0-2 }, paper: { pack: in stock? }, books: 0-2 notebooks,
 *   available / reason: whether the Holiday Bundle upgrade can be offered, and why not.
 * Without stock data everything counts as in stock. Display only: create-checkout checks again.
 */
export default async function handler(req, res) {
  if (req.method === 'POST') return inventoryAlert(req, res);
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  res.setHeader('Cache-Control', 'no-store');

  const stock = await readBundleStock();
  const paper = Object.entries(PREORDER_CONFIG.paper_bundles).filter(([, pack]) => !pack.retired);
  const onSale = isProductOnSale(PREORDER_CONFIG.products.holiday);
  const reason = onSale ? bundleShortage(stock, includedInBundles(1)) : null;
  return res.status(200).json({
    available: onSale && !reason,
    reason,
    printers: Object.fromEntries(PREORDER_CONFIG.available_colors.map((color) => {
      if (PREORDER_CONFIG.sold_out_colors.includes(color)) return [color, 0];
      return [color, stock ? capped(stock.printers[color]) : CAP];
    })),
    paper: Object.fromEntries(paper.map(([key]) => [key, !bundleShortage(stock, { paper: { [key]: 1 } })])),
    books: stock ? capped(stock.books) : CAP,
  });
}
