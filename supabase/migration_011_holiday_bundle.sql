-- Holiday Bundle (2026-12): a duo upgrade bought as one complete package.
--
-- Stock needs no change. A bundle's printers, rolls, and notebooks are already part of the
-- order's color_counts, paper_bundles, roll_counts, memory_books, and memory_book_count, so the
-- existing stock views, shipment trigger, and refunds count each item once. In cart_items the
-- bundle is one line, and `includes` lists what is inside each bundle:
--   {"type":"printer","product":"holiday","slug":"sentimo-holiday-bundle","colors":["pink","white"],
--    "quantity":1,"includes":{"paper":{"classic":1,"dreamy":1},"books":{"duo":1}}}
--
-- This adds what reporting needs. Older orders keep empty or NULL values and are not changed.
--   package_counts   {"holiday":1,"duo":1,"single":2}  printer packages sold (bundle upgrade rate)
--   subtotal_amount  merchandise in cents before discounts, tax, and shipping (from Stripe)
--   discount_amount  discount in cents (from Stripe)
--   promotion_code   code used, such as HOLIDAY10
--
-- Safe to apply while the site is live and safe to re-run: until these columns exist, the
-- webhook saves orders without them. Apply after migration_010.
BEGIN;

-- Already there if migration_009 was applied.
ALTER TABLE public.preorders
  ADD COLUMN IF NOT EXISTS cart_items JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.preorders
  ADD COLUMN IF NOT EXISTS package_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS subtotal_amount INTEGER,
  ADD COLUMN IF NOT EXISTS discount_amount INTEGER,
  ADD COLUMN IF NOT EXISTS promotion_code TEXT;

ALTER TABLE public.preorders DROP CONSTRAINT IF EXISTS preorders_package_counts_is_object;
ALTER TABLE public.preorders
  ADD CONSTRAINT preorders_package_counts_is_object CHECK (jsonb_typeof(package_counts) = 'object');

COMMENT ON COLUMN public.preorders.package_counts IS
  'Printer packages sold: {"holiday":n,"duo":n,"single":n}. Empty for orders before December 2026.';
COMMENT ON COLUMN public.preorders.subtotal_amount IS
  'Merchandise in cents before discounts, tax, and shipping, as charged by Stripe.';
COMMENT ON COLUMN public.preorders.discount_amount IS
  'Discount in cents, as applied by Stripe.';

NOTIFY pgrst, 'reload schema';
COMMIT;
