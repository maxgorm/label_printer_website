import inventoryAlert from './_inventory-alert.js';
import PREORDER_CONFIG, { isProductOnSale } from './_config.js';
import { bundleShortage, includedInBundles, readBundleStock } from './_bundle.js';

/**
 * Whether the Holiday Bundle upgrade can be offered, and why not. Printer availability is
 * per color, capped at the two a bundle can use, so real stock levels are never exposed.
 * Display only: create-checkout checks stock again.
 */
export default async function handler(req, res) {
  if (req.method === 'POST') return inventoryAlert(req, res);
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  res.setHeader('Cache-Control', 'no-store');

  const holiday = PREORDER_CONFIG.products.holiday;
  if (!isProductOnSale(holiday)) return res.status(200).json({ available: false, reason: null });

  const stock = await readBundleStock();
  const reason = bundleShortage(stock, includedInBundles(1));
  const printers = Object.fromEntries(PREORDER_CONFIG.available_colors.map((color) => [
    color,
    stock ? Math.max(0, Math.min(holiday.printer_count, stock.printers[color] ?? 0)) : holiday.printer_count,
  ]));
  return res.status(200).json({ available: !reason, reason, printers });
}
