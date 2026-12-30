# Sentimo orders and inventory

The Supabase `preorders` table stores both website and TikTok orders. `order_number` is the five-digit seller order number, starting at `00010`; `00001`-`00009` are reserved for testers. Supabase automatically assigns the next number on insert. `channel` identifies the source, `color_counts` contains the number of physical printers by color, and `quantity` is the number of purchased packages. The `inventory_stock` view shows `physical_on_hand`, `sold_unshipped`, and `available_to_sell` for each color.

```sql
SELECT * FROM public.inventory_stock ORDER BY color;
SELECT order_number, created_at, channel, external_order_id, email, quantity, color_counts,
       order_status, fulfillment_status
FROM public.preorders ORDER BY created_at DESC;
```

The opening balance is 400 white, 400 pink, and 200 black. Two creator/giveaway units are recorded as movements: one white and one pink. The `inventory_stock` view calculates current availability from live orders and movements, so use it for the latest counts.

When a paid order ships, change its `fulfillment_status` to `shipped` or `fulfilled`. A database trigger records a negative physical movement for each color once; the order stops counting as unshipped. Do not add a second manual shipment movement for the same order. To record another giveaway, damage, return, or correction, insert a row in `inventory_movements` with a unique `reference_key` and signed `quantity_delta`.

Website orders are inserted from the Stripe `checkout.session.completed` webhook. An insert failure returns an error to Stripe so it can retry. Customer confirmation emails come from `noreply@sentimonotes.com` through Resend after the order is saved. Historical backfilled orders are not emailed by the backfill.

TikTok Shop can use the same table and stock view, but an automatic feed needs a TikTok Shop Partner Center app, seller authorization, and the Order Information API scope. Until that connection exists, TikTok orders must be entered with `channel = 'tiktok'`, the exact TikTok `external_order_id`, the SKU-derived `color_counts`, and the correct order and fulfillment statuses. The database enforces one row per TikTok order ID. Do not treat a paid TikTok order as a website Stripe checkout.

The migrations are `supabase/migration_002_orders_inventory.sql`, `supabase/migration_003_order_numbers.sql`, and `supabase/migration_004_gapless_order_numbers.sql`, applied in that order. The last migration assigns numbers in a database transaction so failed or duplicate inserts do not create gaps. Keep Stripe, Supabase service-role, and Resend keys only in Vercel environment variables; never place them in this repository.

## Thermal paper rolls

Paper is tracked per roll color in `paper_movements`, with the `paper_stock` view (`physical_on_hand`, `sold_unshipped`, `available_to_sell`). Orders store `paper_bundles` (packs) and `roll_counts` (rolls). Opening stock on 2026-10-07 is 39 white rolls (13 Classic packs) and 12 rolls each of pink, purple, yellow, mint, blue and orange (12 Sweet packs and 12 Bright packs). Marking an order shipped deducts its rolls once, in the same trigger as printers. Record giveaways, damage and corrections by inserting into `paper_movements` with a unique `reference_key`. Apply `supabase/migration_005_paper_and_tracking.sql` after migration 004.

From 2026-11 the Sweet and Bright packs are retired and the new supplier's **Dreamy** pack (1 roll each of white, lavender, yellow, pink and blue) replaces them. `supabase/migration_007_dreamy_paper.sql` adds the `lavender` roll color. Record the new supplier's rolls in `paper_movements` (template at the end of that migration) before selling Dreamy, since checkout blocks a pack when any of its colors is out of stock.

## Cart orders

From 2026-11 the website uses a cart, so one order can hold several printer lines (for example a pink and white 2-Pack plus a black single printer) and paper packs. Stock still comes from `color_counts`, `paper_bundles` and `roll_counts`, which add up every line. `supabase/migration_009_cart_items.sql` adds `cart_items`, a per-line list for packing: printers with their product, colors and quantity, and paper packs with `addon: true` on the discounted pack. When a cart mixes single printers and 2-Packs, `product_slug` is `sentimo-mixed`, `quantity` counts printer packages, and `unit_price` is empty. The webhook saves orders without `cart_items` until the migration is applied.

## Memory Books

From 2026-11 the site sells Memory Books (A6 kraft notebooks): **Memory Book** (`MEMORY-BOOK-1`, one notebook, $4.99) and **Memory Book Duo** (`MEMORY-BOOK-2`, two notebooks, $7.99). Both draw from one notebook stock, counted in physical books, in `book_movements` with the one-row `book_stock` view (`physical_on_hand`, `sold_unshipped`, `available_to_sell`). Orders store `memory_books` (units per variant, e.g. `{"duo":1}`) and `memory_book_count` (physical books, e.g. `2`); a database check keeps the two consistent. `cart_items` lists each book line with its SKU and `books` count for packing. Marking an order shipped deducts its notebooks once, in the same trigger as printers and paper.

Apply `supabase/migration_010_memory_books.sql` after migration 009 and before deploying the Memory Book code, then record the notebooks on hand (template at the end of the migration). Checkout blocks Memory Books when `available_to_sell` is too low, so they cannot sell until that opening stock is recorded. Memory Book quantities are per order, like paper packs: choosing two printer sets does not double the books.

```sql
SELECT * FROM public.book_stock;
```

## Out of stock on the site

The site reads `available_to_sell` through `/api/bundle-availability` and grays out whatever has run out: a printer color, a paper pack, or Memory Books. Everything else stays on sale. Hovering over or tapping a sold-out printer color says it will be back in stock soon. Checkout checks stock again for every order, printers included, so keep `inventory_movements`, `paper_movements`, and `book_movements` up to date: a color at 0 cannot be sold, and it comes back by itself once you record new stock. If Supabase cannot be reached, everything counts as in stock.

To stop selling a color while some are left, add it to `sold_out_colors` in `api/_config.js` and deploy. Stock counts stay accurate. Remove it from the list when you restock; recording new stock alone does not bring it back.

To see it without changing stock: `npm run dev -- --sold-out=black` (also `pink`, `white`, `classic`, `dreamy`, `books`, separated by commas).

## Holiday Bundle

The duo has an optional Holiday Bundle upgrade. It has no stock of its own. Each bundle uses 2 printers, 1 Classic Pack (3 white rolls), 1 Dreamy Pack (5 rolls), and 2 Memory Books. These are already in the order's `color_counts`, `paper_bundles`, `roll_counts`, and `memory_book_count`, together with any extras, so reserving, shipping, cancelling, and refunding work as they do for other orders. Do not add stock movements for a bundle. In `cart_items` a bundle is one line, and its `includes` lists what is inside each bundle; do not count those again.

The bundle is on sale through December 31, 2026. The site turns the upgrade off when a component runs out, and checkout checks the whole cart again.

`supabase/migration_011_holiday_bundle.sql` adds `package_counts` (such as `{"holiday":1}`), plus `subtotal_amount`, `discount_amount`, and `promotion_code` as charged by Stripe. Until it is applied, orders still save, with the bundle contents and discount in `notes`.

## Shipping and tracking

Set `tracking_number` (and optionally `tracking_carrier`) and `fulfillment_status = 'shipped'` on an order. A Supabase Database Webhook calls `/api/shipment-notify`, which emails the customer once and sets `shipping_email_sent_at`. See `SETUP.md`.
