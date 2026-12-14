/**
 * POST /api/custom-order
 * Emails a custom order request from /custom-order to support, so the team can reply with a
 * quote for the order total and shipping. Nothing is charged and no stock is reserved.
 *
 * Body (JSON): { name, email, address: { line1, line2?, city, region?, postal_code?, country },
 *   items: the same shape as the cart (api/_cart.js), notes?, website? }
 * Prices in the email come from the server config. `website` is a honeypot.
 */
import { Resend } from 'resend';
import PREORDER_CONFIG, { printerPriceCents } from './_config.js';
import { describePrinterLine, normalizeCart } from './_cart.js';

export const CUSTOM_ORDER_LIMITS = {
  name: 100, email: 254, line1: 200, line2: 200, city: 100, region: 100, postal_code: 20, notes: 2000,
};

const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
const regionNames = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });

/** Trimmed single-line text, '' when missing, or null when it is too long. */
function cleanLine(value, max) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim();
  return text.length > max ? null : text;
}

function cleanNotes(value, max) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n\t]/gu, '').trim();
  return text.length > max ? null : text;
}

/** Returns { request } or { error }. */
export function validateCustomOrder(input = {}, now = new Date()) {
  const limits = CUSTOM_ORDER_LIMITS;
  const address = input.address && typeof input.address === 'object' ? input.address : {};

  const name = cleanLine(input.name, limits.name);
  if (!name) return { error: 'Please enter your full name.' };
  const email = cleanLine(input.email, limits.email);
  if (!email || !EMAIL_RE.test(email)) return { error: 'Please enter a valid email address.' };

  const line1 = cleanLine(address.line1, limits.line1);
  if (!line1) return { error: 'Please enter your street address.' };
  const city = cleanLine(address.city, limits.city);
  if (!city) return { error: 'Please enter your city.' };
  const line2 = cleanLine(address.line2, limits.line2);
  const region = cleanLine(address.region, limits.region);
  const postalCode = cleanLine(address.postal_code, limits.postal_code);
  if (line2 === null || region === null || postalCode === null) {
    return { error: 'Part of your address is too long. Please shorten it.' };
  }
  const country = typeof address.country === 'string' ? address.country.trim().toUpperCase() : '';
  const countryName = /^[A-Z]{2}$/.test(country) && country !== 'ZZ' ? regionNames.of(country) : undefined;
  if (!countryName) return { error: 'Please choose your country.' };

  const notes = cleanNotes(input.notes, limits.notes);
  if (notes === null) return { error: `Please keep your note under ${limits.notes} characters.` };

  if (!Array.isArray(input.items) || !input.items.length) return { error: 'Please add at least one product.' };
  const cart = normalizeCart({ items: input.items });
  if (cart.error) return { error: cart.error };

  const { products, paper_bundles: paper, memory_books: books } = PREORDER_CONFIG;
  const lines = [
    ...cart.printers.map((line) => ({
      text: describePrinterLine(line),
      cents: printerPriceCents(products[line.product], now) * line.quantity,
    })),
    ...Object.entries(cart.paper).map(([bundle, quantity]) => ({
      text: `${paper[bundle].label} Paper × ${quantity} (${paper[bundle].roll_summary})`,
      cents: paper[bundle].price_cents * quantity,
    })),
    ...Object.entries(cart.books).map(([variant, quantity]) => ({
      text: `${books[variant].label} × ${quantity}`,
      cents: books[variant].price_cents * quantity,
    })),
  ];

  return {
    request: {
      name,
      email,
      address: { line1, line2, city, region, postal_code: postalCode, country, country_name: countryName },
      lines,
      subtotal_cents: lines.reduce((sum, line) => sum + line.cents, 0),
      notes,
    },
  };
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function dollars(cents) {
  return `$${(cents / 100).toFixed(2)}`;
}

function addressLines({ name, address }) {
  return [
    name,
    address.line1,
    address.line2,
    [address.city, address.region, address.postal_code].filter(Boolean).join(', '),
    `${address.country_name} (${address.country})`,
  ].filter(Boolean);
}

export function buildCustomOrderEmail(request) {
  const { name, email, address, lines, subtotal_cents: subtotal, notes } = request;
  const muted = 'color:#6B7280;font-size:14px';
  const cell = 'padding:8px 0;border-bottom:1px solid #F3F4F6';
  const rows = lines.map((line) => `<tr><td style="${cell}">${escapeHtml(line.text)}</td><td style="${cell};text-align:right">${dollars(line.cents)}</td></tr>`);
  return {
    subject: `Custom order request: ${name} (${address.country_name})`,
    html: `<div style="font-family:Arial,sans-serif;color:#1F2937;max-width:560px">
<h2 style="color:#F53F7B;margin:0 0 4px">Custom order request</h2>
<p style="${muted};margin:0 0 20px">Reply to this email to send ${escapeHtml(name)} a quote.</p>
<h3 style="margin:0 0 4px">Customer</h3>
<p style="margin:0 0 20px">${escapeHtml(name)}<br><a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a></p>
<h3 style="margin:0 0 4px">Ship to</h3>
<p style="margin:0 0 20px">${addressLines(request).map(escapeHtml).join('<br>')}</p>
<h3 style="margin:0 0 4px">Order</h3>
<table style="width:100%;border-collapse:collapse">
${rows.join('\n')}
<tr><td style="padding:8px 0"><strong>Products subtotal</strong></td><td style="padding:8px 0;text-align:right"><strong>${dollars(subtotal)}</strong></td></tr>
</table>
<p style="${muted};margin:0 0 20px">At current website prices, in USD. Shipping, taxes, and duties are not included.</p>
${notes ? `<h3 style="margin:0 0 4px">Note</h3>\n<p style="white-space:pre-wrap;margin:0">${escapeHtml(notes)}</p>` : ''}
</div>`,
    text: [
      'Custom order request',
      '',
      `Customer: ${name} <${email}>`,
      '',
      'Ship to:',
      ...addressLines(request),
      '',
      'Order:',
      ...lines.map((line) => `- ${line.text}: ${dollars(line.cents)}`),
      `Products subtotal: ${dollars(subtotal)} (USD, before shipping, taxes, and duties)`,
      ...(notes ? ['', 'Note:', notes] : []),
    ].join('\n'),
  };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader?.('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const input = req.body && typeof req.body === 'object' ? req.body : {};

  // Bots fill every field; people never see this one. Pretend it worked.
  if (typeof input.website === 'string' && input.website.trim()) {
    return res.status(200).json({ ok: true });
  }

  const { request, error } = validateCustomOrder(input);
  if (error) return res.status(400).json({ error });

  const failed = `We couldn’t send your request. Please try again, or email us at ${PREORDER_CONFIG.support_email}.`;
  if (!process.env.RESEND_API_KEY) {
    console.error('custom-order: RESEND_API_KEY is not configured');
    return res.status(503).json({ error: failed });
  }

  // The email is the only record of the request, so only report success once Resend accepts it.
  try {
    const resend = new Resend(process.env.RESEND_API_KEY);
    const { error: mailError } = await resend.emails.send({
      from: PREORDER_CONFIG.confirmation_from,
      to: PREORDER_CONFIG.support_email,
      replyTo: request.email,
      ...buildCustomOrderEmail(request),
    });
    if (mailError) throw new Error(mailError.message || mailError.name || 'Resend error');
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('custom-order: email failed:', err.message || err);
    return res.status(502).json({ error: failed });
  }
}
