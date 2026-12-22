import Stripe from 'stripe';
import { createClient } from '@supabase/supabase-js';

// This endpoint uses the existing storefront credentials, not browser-visible
// credentials. It exposes only explicitly allowlisted read operations.
const PROJECT = 'https://unfqtgjqgsmkzmlagdxy.supabase.co';
const PUBLIC_KEY = 'sb_publishable_8Cj0CUA4ED7zA_eUpJIBdg_u2hrx7bm';
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const SESSION = /^cs_(?:live|test)_[A-Za-z0-9]{1,180}$/;
const ADDRESS_KEYS = ['line1', 'line2', 'city', 'state', 'postal_code', 'country'];
const clean = (s, max = 160) => typeof s === 'string' ? s.trim().slice(0, max) : '';
const usCountry = /^(?:us|usa|unitedstates|unitedstatesofamerica)$/;

function billingAddress(session) {
  // The charge is a snapshot of the billing details at payment time. Checkout
  // details are a fallback only when Checkout explicitly collected billing.
  const payment = session.payment_intent?.latest_charge?.billing_details?.address;
  const checkout = session.billing_address_collection === 'required' ? session.customer_details?.address : null;
  const preferred = [payment, checkout].find(a => clean(a?.line1)) ||
    [payment, checkout].find(a => ADDRESS_KEYS.some(k => clean(a?.[k])));
  return preferred ? Object.fromEntries(ADDRESS_KEYS.map(k => [k, clean(preferred[k]) || null])) : null;
}

export function makeHandler({fetcher = fetch, client = createClient, StripeClient = Stripe, env = process.env} = {}) {
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return res.status(405).json({error:'Method not allowed.'});
    }
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))
      return res.status(415).json({error:'Expected JSON.'});
    const bearer = req.headers.authorization;
    if (typeof bearer !== 'string' || !/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(bearer) || bearer.length > 4096)
      return res.status(401).json({error:'Sign in to continue.'});
    const {action,id} = req.body || {};
    if (!(action === 'destinations' && id === undefined || action === 'billing' && typeof id === 'string' && UUID.test(id)))
      return res.status(400).json({error:'Invalid operation.'});
    try {
      const who = await fetcher(PROJECT + '/rest/v1/rpc/sentimo_dashboard_who', {
        method:'POST', redirect:'error', signal:AbortSignal.timeout(3500),
        headers:{apikey:PUBLIC_KEY, authorization:bearer, 'Content-Type':'application/json'}, body:'{}',
      });
      if (!who.ok) return res.status([400,401,403].includes(who.status) ? 403 : 502).json({error:'Could not verify dashboard access.'});
      const member = await who.json();
      if (typeof member !== 'string' || !member) return res.status(403).json({error:'Dashboard access required.'});
      if (env.SUPABASE_URL?.trim().replace(/\/$/, '') !== PROJECT || !env.SUPABASE_SERVICE_ROLE_KEY?.trim())
        return res.status(503).json({error:'Order source is unavailable.'});
      const db = client(PROJECT, env.SUPABASE_SERVICE_ROLE_KEY.trim(), {auth:{persistSession:false, autoRefreshToken:false}});
      if (action === 'billing') {
        const {data,error} = await db.from('preorders').select('stripe_checkout_session_id').eq('id',id).abortSignal(AbortSignal.timeout(3500)).maybeSingle();
        if (error) throw error;
        if (!data) return res.status(404).json({error:'Order not found.'});
        if (!SESSION.test(data.stripe_checkout_session_id || '')) return res.status(200).json({billing:null});
        const key = env.STRIPE_SECRET_KEY?.trim();
        if (!key) return res.status(503).json({error:'Billing source is unavailable.'});
        const stripe = new StripeClient(key, {timeout:4500, maxNetworkRetries:0});
        let session;
        try {
          session = await stripe.checkout.sessions.retrieve(data.stripe_checkout_session_id, {expand:['payment_intent.latest_charge']});
        } catch (e) {
          if (e?.code === 'resource_missing') return res.status(200).json({billing:null});
          throw e;
        }
        return res.status(200).json({billing:billingAddress(session)});
      }
      const groups = new Map();
      const deadline = AbortSignal.timeout(8000);
      let total = 0, absent = 0, shippedAbsent = 0;
      for (let offset = 0; ; offset += 500) {
        if (offset >= 100000) return res.status(503).json({error:'Too many orders for one map.'});
        const {data,error} = await db.from('preorders').select('shipping_city,shipping_state,shipping_country,shipping_postal_code,fulfillment_status')
          .or('order_status.in.(paid,partially_refunded),fulfillment_status.in.(shipped,fulfilled)')
          .order('id').range(offset, offset+499).abortSignal(deadline);
        if (error || !Array.isArray(data)) throw Error('Could not read order destinations.');
        for (const row of data) {
          const country = clean(row.shipping_country, 120), city = clean(row.shipping_city, 120), region = clean(row.shipping_state, 120);
          total++;
          const shipped = ['shipped', 'fulfilled'].includes(row.fulfillment_status);
          if (!country) { absent++; if (shipped) shippedAbsent++; continue; }
          // ZIP areas help with U.S. aliases and small places the city index misses.
          // Strip ZIP+4 and omit all non-U.S. postal codes before returning the groups.
          const postal = usCountry.test(country.toLowerCase().replace(/[^a-z]/g,''))
            ? clean(row.shipping_postal_code, 24).match(/^([0-9]{5})(?:-?[0-9]{4})?$/)?.[1] || null : null;
          const values = [country,region,city,postal||''];
          const key = JSON.stringify(values.map(s => s.toLowerCase()));
          const existing = groups.get(key);
          if (existing) { existing.count++; if (shipped) existing.shippedCount++; }
          else groups.set(key, {country, region, city, ...(postal?{postal}:{}), count:1, shippedCount:shipped?1:0});
        }
        if (data.length < 500) break;
      }
      return res.status(200).json({destinations:[...groups.values()], total, absent, shippedAbsent});
    } catch {
      // Do not log Stripe objects, addresses, request IDs, or bearer tokens.
      return res.status(502).json({error:'Could not load information from the order source.'});
    }
  };
}

export default makeHandler();
