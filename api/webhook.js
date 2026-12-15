import Stripe from 'stripe';
import { createClient } from '@supabase/supabase-js';
import { Resend } from 'resend';
import PREORDER_CONFIG from './_config.js';
import { describePaper, parsePaperMetadata, rollCountsFor } from './_paper.js';
import { bookCountFor, describeBooks, parseBookMetadata } from './_books.js';
import { addCounts, bundleCountFor, describeIncluded, includedInBundles, parseBundleContents } from './_bundle.js';
import { colorCountsForPrinters, describePrinterLine, parsePrinterItems } from './_cart.js';
import { buildPurchaseEvent, checkoutPhone, metaConfigured, reportingAttribution, sendCapiEvents } from './_meta.js';

// Disable body parsing so we can read the raw body for signature verification
export const config = {
  api: {
    bodyParser: false,
  },
};

async function getRawBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (!process.env.STRIPE_SECRET_KEY || !process.env.STRIPE_WEBHOOK_SECRET) {
    return res.status(500).json({ error: 'Stripe webhook environment is not configured' });
  }

  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY.trim());

  const sig = req.headers['stripe-signature'];
  // Vercel may preserve whitespace pasted with the dashboard secret.
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET.trim();

  let event;
  try {
    const rawBody = await getRawBody(req);
    event = stripe.webhooks.constructEvent(rawBody, sig, webhookSecret);
  } catch (err) {
    console.error('Webhook signature verification failed:', err.message);
    return res.status(400).json({ error: 'Invalid signature' });
  }

  try {
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded':
        await handleCheckoutCompleted(stripe, event.data.object);
        break;

      case 'charge.refunded':
        await handleRefund(event.data.object);
        break;

      default:
        // Unhandled event type — acknowledge receipt
        break;
    }

    return res.status(200).json({ received: true });
  } catch (err) {
    console.error(`Error handling event ${event.type}:`, err);
    return res.status(500).json({ error: 'Webhook handler failed' });
  }
}

function getSupabaseClient() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('Supabase environment is not configured');
  }

  return createClient(process.env.SUPABASE_URL.trim(), process.env.SUPABASE_SERVICE_ROLE_KEY.trim());
}

function getResendClient() {
  if (!process.env.RESEND_API_KEY) {
    return null;
  }

  return new Resend(process.env.RESEND_API_KEY.trim());
}

async function handleCheckoutCompleted(stripe, session) {
  const supabase = getSupabaseClient();
  const resend = getResendClient();

  // Customer and shipping details are regular Session fields, not expandable objects.
  const fullSession = await stripe.checkout.sessions.retrieve(session.id);

  if (fullSession.payment_status !== 'paid') {
    return;
  }

  const metadata = fullSession.metadata || {};
  const shipping = fullSession.shipping_details?.address || {};
  const customerEmail = fullSession.customer_details?.email;
  const customerName = fullSession.customer_details?.name || fullSession.shipping_details?.name || '';
  // Required for international orders (customs forms), optional for US orders.
  const customerPhone = checkoutPhone(fullSession);
  const international = Boolean(shipping.country) && shipping.country !== 'US';
  const shipLabel = metadata.expected_ship ||
    (international ? PREORDER_CONFIG.international_ship_label : PREORDER_CONFIG.expected_ship_label);
  const quantity = parseInt(metadata.quantity, 10) || 1;
  // No printer in the order: paper only ("paper") or accessories including Memory Books ("accessories").
  const paperOnly = metadata.product_key === 'paper' || metadata.product_key === 'accessories';
  // Cart checkouts list every printer line in `printer_items`; older sessions have one
  // product with its colors in printer_color_1/2.
  const printerLines = paperOnly ? [] : parsePrinterItems(metadata);
  const mixed = metadata.product_key === 'mixed';
  const product = paperOnly || mixed ? null : (PREORDER_CONFIG.products[metadata.product_key] ||
    Object.values(PREORDER_CONFIG.products).find(({ slug }) => slug === metadata.product_slug) ||
    PREORDER_CONFIG.products[PREORDER_CONFIG.default_product]);
  if (mixed && !printerLines.length) throw new Error('Mixed printer order is missing printer lines');
  const productName = paperOnly
    ? (metadata.product_name || 'Sentimo Thermal Paper')
    : (metadata.product_name || (product ? product.name : 'Sentimo Printers'));
  // Per-package price; null when a cart mixes single printers and 2-Packs.
  const unitPrice = paperOnly || mixed ? null : (parseInt(metadata.unit_price_cents, 10) || product.unit_price_cents);
  const printerColors = paperOnly ? '' : (printerLines.length > 1
    ? printerLines.map(describePrinterLine).join('; ')
    : formatPrinterColors(metadata.printer_colors));
  const colorCounts = paperOnly ? {} : (printerLines.length
    ? colorCountsForPrinters(printerLines)
    : parseColorCounts(metadata, product.printer_count, quantity));
  // A bundle is one cart line. `includes` lists the accessories inside each one; they are added
  // to the order's stock counts below and never become separate purchased lines.
  const bundleCount = bundleCountFor(printerLines);
  const bundleContents = bundleCount ? parseBundleContents(metadata) : null;
  const included = bundleCount ? includedInBundles(bundleCount, bundleContents) : includedInBundles(0);
  const cartItems = [
    ...printerLines.map(({ product: key, colors, quantity: count }) => ({
      type: 'printer', product: key, slug: PREORDER_CONFIG.products[key].slug, colors, quantity: count,
      ...(key === 'holiday' ? { includes: bundleContents } : {}),
    })),
    ...Object.entries(parsePaperMetadata(metadata).listed).map(([bundle, packs]) => ({ type: 'paper', bundle, quantity: packs })),
    ...(metadata.paper_addon ? [{ type: 'paper', bundle: metadata.paper_addon, quantity: 1, addon: true }] : []),
  ];
  const paper = parsePaperMetadata(metadata);
  const memoryBooks = parseBookMetadata(metadata);
  // A Memory Book Duo is two physical books; `books` makes that explicit on packing lists.
  for (const [variant, units] of Object.entries(memoryBooks.items)) {
    cartItems.push({
      type: 'book', variant, sku: PREORDER_CONFIG.memory_books[variant].sku, quantity: units,
      books: PREORDER_CONFIG.memory_books[variant].books * units,
    });
  }
  if (paperOnly && !Object.keys(paper.bundles).length && !memoryBooks.books) {
    throw new Error('Accessory order is missing thermal paper bundles and Memory Books');
  }
  const paperSummary = describePaper(paper);
  const bookSummary = describeBooks(memoryBooks.items);
  const bundleSummary = bundleCount ? `${bundleCount} × Holiday Bundle, including ${describeIncluded(included)}` : '';
  // Everything that physically ships: accessories bought separately plus those in bundles.
  const orderPaper = addCounts(paper.bundles, included.paper);
  const orderBooks = addCounts(memoryBooks.items, included.books);
  const discountAmount = fullSession.total_details?.amount_discount ?? 0;
  const promotionCode = await findPromotionCode(stripe, fullSession, discountAmount);
  const shippingAmount = fullSession.total_details?.amount_shipping ?? null;
  const totalAmount = fullSession.amount_total;

  // Stripe retries events. Read first so routine retries do not consume an order number.
  const { data: priorOrder, error: priorError } = await supabase.from('preorders')
    .select('id')
    .eq('stripe_checkout_session_id', fullSession.id)
    .maybeSingle();
  if (priorError) throw priorError;

  if (!priorOrder) {
    const orderRow = {
      stripe_checkout_session_id: fullSession.id,
      stripe_payment_intent_id: fullSession.payment_intent,
      stripe_customer_id: fullSession.customer || null,
      email: customerEmail,
      full_name: customerName,
      product_slug: paperOnly ? (metadata.product_slug || 'sentimo-paper') : (metadata.product_slug || (product ? product.slug : 'sentimo-mixed')),
      channel: 'web',
      color_counts: colorCounts,
      paper_bundles: orderPaper,
      roll_counts: rollCountsFor(orderPaper),
      memory_books: orderBooks,
      memory_book_count: bookCountFor(orderBooks),
      shipping_amount: shippingAmount,
      source_created_at: new Date(fullSession.created * 1000).toISOString(),
      quantity: quantity,
      unit_price: unitPrice,
      total_amount: totalAmount,
      currency: fullSession.currency || PREORDER_CONFIG.currency,
      order_type: metadata.order_type || PREORDER_CONFIG.order_type,
      expected_ship_label: shipLabel,
      order_status: 'paid',
      fulfillment_status: 'pending',
      refund_status: null,
      refund_amount: null,
      shipping_name: customerName,
      shipping_line1: shipping.line1 || null,
      shipping_line2: shipping.line2 || null,
      shipping_city: shipping.city || null,
      shipping_state: shipping.state || null,
      shipping_postal_code: shipping.postal_code || null,
      shipping_country: shipping.country || null,
      notes: [
        printerColors ? `Printer colors: ${printerColors}` : '',
        bundleSummary,
        paperSummary ? `${bundleCount ? 'Extra thermal paper' : 'Thermal paper'}: ${paperSummary}` : '',
        bookSummary ? `${bundleCount ? 'Extra Memory Books' : 'Memory Books'}: ${bookSummary}` : '',
        discountAmount ? `Discount: ${promotionCode ? `${promotionCode}, ` : ''}${formatCurrency(discountAmount, fullSession.currency)}` : '',
        customerPhone ? `Phone: ${customerPhone}` : '',
      ].filter(Boolean).join(' | ') || null,
    };

    // Until a migration adds an optional column, save the order without it. Colors, paper,
    // and the notes line (which lists Memory Books) still hold what is needed to fulfill it.
    const row = {
      ...orderRow,
      cart_items: cartItems,
      package_counts: packageCounts(printerLines),
      // As Stripe charged them: merchandise before discounts, and the discount taken off.
      subtotal_amount: fullSession.amount_subtotal ?? null,
      discount_amount: discountAmount,
      promotion_code: promotionCode,
    };
    let { error: dbError } = await supabase.from('preorders').insert(row);
    for (let attempt = 0; dbError && attempt < OPTIONAL_ORDER_COLUMNS.length; attempt += 1) {
      const missing = OPTIONAL_ORDER_COLUMNS.find(({ column }) => column in row && isMissingColumn(dbError, column));
      if (!missing) break;
      console.error(`preorders.${missing.column} is missing; apply supabase/${missing.migration}`);
      delete row[missing.column];
      ({ error: dbError } = await supabase.from('preorders').insert(row));
    }

    // A concurrent delivery can still race the read; the unique session ID is authoritative.
    if (dbError && dbError.code !== '23505') throw dbError;
  }

  const { data: savedOrder, error: readError } = await supabase
    .from('preorders')
    .select('id, order_number, confirmation_email_sent_at')
    .eq('stripe_checkout_session_id', fullSession.id)
    .single();
  if (readError || !savedOrder) throw readError || new Error('Saved order not found');

  // Send confirmation email
  if (customerEmail && !savedOrder.confirmation_email_sent_at) {
    if (!resend) throw new Error('Resend is not configured for order confirmations');
    const { error: emailError } = await resend.emails.send({
        from: PREORDER_CONFIG.confirmation_from,
        to: customerEmail,
        subject: 'Your Sentimo order is confirmed',
        html: buildConfirmationEmail({
          name: customerName || 'there',
          orderNumber: savedOrder.order_number,
          productName,
          printerColors,
          bundleSummary,
          paperSummary,
          bookSummary,
          discount: discountAmount ? `-${formatCurrency(discountAmount, fullSession.currency)}${promotionCode ? ` (${promotionCode})` : ''}` : '',
          shippingAmount: shippingAmount === null ? '' : (shippingAmount === 0 ? 'Free' : formatCurrency(shippingAmount, fullSession.currency)),
          quantity,
          amount: formatCurrency(totalAmount, fullSession.currency),
          international,
          shipLabel,
        }),
      }, { idempotencyKey: `sentimo-confirmation/${fullSession.id}` });
    if (emailError) throw emailError;
    const { error: updateError } = await supabase.from('preorders')
      .update({ confirmation_email_sent_at: new Date().toISOString() })
      .eq('id', savedOrder.id);
    if (updateError) throw updateError;
  }

  await reportMetaPurchase(supabase, fullSession, savedOrder);
}

/**
 * Report one Purchase per paid order to the Meta Conversions API. The event id is
 * derived from the Checkout Session id, so webhook retries reuse it and Meta also
 * deduplicates against the browser event. Skipped without consent or Meta config.
 * Only transient Meta failures throw, so Stripe retries the (idempotent) webhook.
 */
async function reportMetaPurchase(supabase, session, savedOrder) {
  if (!metaConfigured() || session.metadata?.meta_consent !== '1') return;

  // Durable "already sent" flag (migration_006). If the columns are missing, rely on
  // Meta's event_id deduplication instead of failing the order.
  const { data: sentRow, error: sentError } = await supabase.from('preorders')
    .select('meta_purchase_sent_at')
    .eq('id', savedOrder.id)
    .maybeSingle();
  if (!sentError && sentRow?.meta_purchase_sent_at) return;

  const { event, valueCents } = buildPurchaseEvent(session);
  if (valueCents <= 0) return;

  const result = await sendCapiEvents([event]);
  if (!result.ok) {
    if (result.retryable) throw new Error('Meta CAPI delivery failed; retrying via Stripe');
    return;
  }

  const { error: markError } = await supabase.from('preorders').update({
    meta_purchase_event_id: event.event_id,
    meta_purchase_sent_at: new Date().toISOString(),
    meta_purchase_value_cents: valueCents,
    attribution: reportingAttribution(session.metadata),
  }).eq('id', savedOrder.id);
  if (markError) console.error('Could not record Meta purchase status:', markError.message);
}

async function handleRefund(charge) {
  const supabase = getSupabaseClient();
  const resend = getResendClient();

  const paymentIntentId = charge.payment_intent;
  if (!paymentIntentId) return;

  const refundedAmount = charge.amount_refunded;
  const fullyRefunded = refundedAmount >= charge.amount;

  const { error: dbError } = await supabase
    .from('preorders')
    .update({
      order_status: fullyRefunded ? 'refunded' : 'partially_refunded',
      refund_status: fullyRefunded ? 'refunded' : 'partial',
      refund_amount: refundedAmount,
      updated_at: new Date().toISOString(),
    })
    .eq('stripe_payment_intent_id', paymentIntentId);

  if (dbError) throw dbError;

  // Get the order to send refund email
  const { data: order, error: orderError } = await supabase
    .from('preorders')
    .select('id, email, full_name, order_number, total_amount, currency, refund_email_amount')
    .eq('stripe_payment_intent_id', paymentIntentId)
    .single();
  if (orderError || !order) throw orderError || new Error('Refunded order not found');

  if (order.email && order.refund_email_amount !== refundedAmount) {
    if (!resend) throw new Error('Resend is not configured for refund confirmations');
    const { error: emailError } = await resend.emails.send({
        from: PREORDER_CONFIG.confirmation_from,
        to: order.email,
        subject: 'Your Sentimo refund has been processed',
        html: buildRefundEmail({
          name: order.full_name || 'there',
          orderNumber: order.order_number,
          amount: formatCurrency(refundedAmount, order.currency),
        }),
      }, { idempotencyKey: `sentimo-refund/${paymentIntentId}/${refundedAmount}` });
    if (emailError) throw emailError;
    const { error: updateError } = await supabase.from('preorders')
      .update({ refund_email_sent_at: new Date().toISOString(), refund_email_amount: refundedAmount })
      .eq('id', order.id);
    if (updateError) throw updateError;
  }
}

// Columns the webhook can leave out while their migration has not been applied yet.
const OPTIONAL_ORDER_COLUMNS = [
  { column: 'cart_items', migration: 'migration_009_cart_items.sql' },
  { column: 'memory_books', migration: 'migration_010_memory_books.sql' },
  { column: 'memory_book_count', migration: 'migration_010_memory_books.sql' },
  { column: 'package_counts', migration: 'migration_011_holiday_bundle.sql' },
  { column: 'subtotal_amount', migration: 'migration_011_holiday_bundle.sql' },
  { column: 'discount_amount', migration: 'migration_011_holiday_bundle.sql' },
  { column: 'promotion_code', migration: 'migration_011_holiday_bundle.sql' },
];

/** Packages sold per product, e.g. { holiday: 1, single: 2 }. Used for the bundle upgrade rate. */
function packageCounts(printerLines) {
  return addCounts(...printerLines.map(({ product, quantity }) => ({ [product]: quantity })));
}

/** The promotion code the customer used. Reporting only, so a failed lookup never fails the order. */
async function findPromotionCode(stripe, session, discountAmount) {
  const promotion = discountAmount > 0 ? session.discounts?.[0]?.promotion_code : null;
  if (!promotion) return null;
  if (typeof promotion === 'object') return promotion.code || null;
  try {
    return (await stripe.promotionCodes.retrieve(promotion)).code || null;
  } catch (err) {
    console.error('Could not look up the promotion code:', err.message || err);
    return null;
  }
}

/** True when PostgREST/Postgres rejected an insert because `column` does not exist yet. */
function isMissingColumn(error, column) {
  return (error.code === 'PGRST204' || error.code === '42703') && String(error.message || '').includes(column);
}

export function parseColorCounts(metadata, printerCount, packageQuantity) {
  const colors = [metadata.printer_color_1, metadata.printer_color_2]
    .filter(Boolean)
    .map((color) => String(color).trim().toLowerCase());
  if (colors.length !== printerCount ||
      colors.some((color) => !PREORDER_CONFIG.available_colors.includes(color))) {
    throw new Error('Checkout session is missing valid printer colors');
  }
  return colors.reduce((counts, color) => {
    counts[color] = (counts[color] || 0) + packageQuantity;
    return counts;
  }, {});
}

function formatCurrency(amountCents, currency = 'usd') {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: currency.toUpperCase(),
  }).format(amountCents / 100);
}

function formatPrinterColors(value) {
  return String(value || '')
    .split(',')
    .map((color) => color.trim())
    .filter(Boolean)
    .map((color) => PREORDER_CONFIG.color_labels[color] || color)
    .join(', ');
}

function buildConfirmationEmail({ name, orderNumber, productName, printerColors, bundleSummary, paperSummary, bookSummary, discount, shippingAmount, quantity, amount, international, shipLabel }) {
  const shippingLine = international
    ? `Your order has been received and confirmed. International orders typically arrive in ${escapeHtml(shipLabel)}. ${PREORDER_CONFIG.duties_message}`
    : `Your order has been received and confirmed. Orders ship anywhere in the US and typically arrive in ${escapeHtml(shipLabel)}.`;
  return `
    <div style="font-family: 'DM Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 40px 20px; color: #1F2937;">
      <div style="text-align: center; margin-bottom: 32px;">
        <h1 style="color: #F53F7B; font-size: 24px; margin: 0;">Sentimo</h1>
      </div>
      <h2 style="font-size: 20px; margin-bottom: 16px;">Your order is confirmed</h2>
      <p>Hi ${escapeHtml(name)},</p>
      <p>Thank you for ordering Sentimo.</p>
      <p>${shippingLine}</p>
      <p>We'll email you tracking details once your order ships. If we are unable to fulfill your order, you will receive a full refund.</p>
      <div style="background: #FFF9F5; border: 1px solid #FFE8F0; border-radius: 12px; padding: 20px; margin: 24px 0;">
        <h3 style="margin: 0 0 12px 0; font-size: 16px;">Order summary</h3>
        <p style="margin: 4px 0;"><strong>Order number:</strong> ${escapeHtml(orderNumber)}</p>
        <p style="margin: 4px 0;"><strong>Product:</strong> ${escapeHtml(productName)}</p>
        ${printerColors ? `<p style="margin: 4px 0;"><strong>Printer color(s):</strong> ${escapeHtml(printerColors)}</p>` : ''}
        ${bundleSummary ? `<p style="margin: 4px 0;"><strong>Holiday Bundle:</strong> ${escapeHtml(bundleSummary)}</p>` : ''}
        ${paperSummary ? `<p style="margin: 4px 0;"><strong>${bundleSummary ? 'Extra thermal paper' : 'Thermal paper'}:</strong> ${escapeHtml(paperSummary)}</p>` : ''}
        ${bookSummary ? `<p style="margin: 4px 0;"><strong>${bundleSummary ? 'Extra Memory Books' : 'Memory Books'}:</strong> ${escapeHtml(bookSummary)}</p>` : ''}
        <p style="margin: 4px 0;"><strong>Quantity:</strong> ${quantity}</p>
        ${discount ? `<p style="margin: 4px 0;"><strong>Discount:</strong> ${escapeHtml(discount)}</p>` : ''}
        ${shippingAmount ? `<p style="margin: 4px 0;"><strong>Shipping:</strong> ${escapeHtml(shippingAmount)}</p>` : ''}
        <p style="margin: 4px 0;"><strong>Amount paid:</strong> ${escapeHtml(amount)}</p>
      </div>
      <p>If you have any questions, contact us at <a href="mailto:${PREORDER_CONFIG.support_email}" style="color: #F53F7B;">${PREORDER_CONFIG.support_email}</a>.</p>
      <p>Thank you,<br />Sentimo</p>
      <hr style="border: none; border-top: 1px solid #E5E7EB; margin: 32px 0;" />
      <p style="font-size: 12px; color: #9CA3AF;">Sentimo™ is a trademark of Sentimo L.L.C.</p>
    </div>
  `;
}

function buildRefundEmail({ name, orderNumber, amount }) {
  return `
    <div style="font-family: 'DM Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 40px 20px; color: #1F2937;">
      <div style="text-align: center; margin-bottom: 32px;">
        <h1 style="color: #F53F7B; font-size: 24px; margin: 0;">Sentimo</h1>
      </div>
      <h2 style="font-size: 20px; margin-bottom: 16px;">Your refund has been processed</h2>
      <p>Hi ${escapeHtml(name)},</p>
      <p>Your refund for Sentimo has been processed to your original payment method.</p>
      <div style="background: #FFF9F5; border: 1px solid #FFE8F0; border-radius: 12px; padding: 20px; margin: 24px 0;">
        <h3 style="margin: 0 0 12px 0; font-size: 16px;">Refund details</h3>
        <p style="margin: 4px 0;"><strong>Order number:</strong> ${escapeHtml(orderNumber)}</p>
        <p style="margin: 4px 0;"><strong>Amount refunded:</strong> ${escapeHtml(amount)}</p>
      </div>
      <p>Please allow your payment provider time to post the refund to your account.</p>
      <p>Thank you,<br />Sentimo</p>
      <hr style="border: none; border-top: 1px solid #E5E7EB; margin: 32px 0;" />
      <p style="font-size: 12px; color: #9CA3AF;">Sentimo™ is a trademark of Sentimo L.L.C.</p>
    </div>
  `;
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
