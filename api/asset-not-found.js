/**
 * 404 for missing files under /assets/ (see the rewrite in vercel.json).
 * vercel.json caches everything under /assets/ for a year, errors included, so a
 * file requested mid-deploy could stay a 404 in Cloudflare. A function's
 * Cache-Control overrides vercel.json. Files that exist never reach this.
 */
export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  return res.status(404).send('Not found');
}
