import { createClient } from '@supabase/supabase-js';
import { Resend } from 'resend';
import PREORDER_CONFIG from './_config.js';

const thresholds = { printer: 20, paper: 5, books: 20 };

export function stockItems(printers, rolls, books) {
  const printerCounts = Object.fromEntries(printers.map(row => [row.color, row.available_to_sell]));
  const rollCounts = Object.fromEntries(rolls.map(row => [row.color, row.available_to_sell]));
  return [
    ...PREORDER_CONFIG.available_colors.map(color => ({
      key: 'printer-' + color, label: PREORDER_CONFIG.color_labels[color] + ' printers',
      quantity: printerCounts[color] ?? 0, threshold: thresholds.printer,
    })),
    ...Object.entries(PREORDER_CONFIG.paper_bundles).filter(([, pack]) => !pack.retired).map(([key, pack]) => ({
      key: 'paper-' + key, label: pack.label + ' paper packs',
      quantity: Math.min(...Object.entries(pack.rolls).map(([color, count]) => Math.floor((rollCounts[color] ?? 0) / count))),
      threshold: thresholds.paper,
    })),
    { key: 'books', label: 'Memory Book notebooks', quantity: books.available_to_sell, threshold: thresholds.books },
  ];
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const token = req.headers['x-inventory-alert-token'];
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  try {
    const supabase = createClient(process.env.SUPABASE_URL.trim(), process.env.SUPABASE_SERVICE_ROLE_KEY.trim());
    const auth = await supabase.rpc('verify_inventory_alert_token', { token });
    if (auth.error) throw auth.error;
    if (!auth.data) return res.status(401).json({ error: 'Unauthorized' });

    const [printers, rolls, books] = await Promise.all([
      supabase.from('inventory_stock').select('color, available_to_sell'),
      supabase.from('paper_stock').select('color, available_to_sell'),
      supabase.from('book_stock').select('available_to_sell').single(),
    ]);
    for (const result of [printers, rolls, books]) {
      if (result.error) throw result.error;
    }
    const items = stockItems(printers.data, rolls.data, books.data);
    const resend = new Resend(process.env.RESEND_API_KEY.trim());
    let sent = 0;
    for (const item of items) {
      const state = supabase.from('inventory_alert_state');
      if (item.quantity > item.threshold) {
        const { error } = await state.delete().eq('item_key', item.key);
        if (error) throw error;
        continue;
      }
      const { error: insertError } = await state.upsert({
        item_key: item.key, quantity: item.quantity,
      }, { onConflict: 'item_key', ignoreDuplicates: true });
      if (insertError) throw insertError;
      const { data: episode, error: readError } = await supabase.from('inventory_alert_state')
        .select('episode_id, quantity, sent_at').eq('item_key', item.key).single();
      if (readError) throw readError;
      if (episode.sent_at) continue;

      const { error: emailError } = await resend.emails.send({
        from: PREORDER_CONFIG.confirmation_from,
        to: 'support@sentimonotes.com',
        subject: 'Sentimo low stock: ' + item.label,
        text: item.label + ' reached ' + episode.quantity + ' available to sell (alert threshold: ' + item.threshold + '). Please arrange a restock. Counts reflect paid, unshipped orders.',
      }, { idempotencyKey: 'sentimo-stock/' + episode.episode_id });
      if (emailError) throw emailError;
      const { error: updateError } = await supabase.from('inventory_alert_state')
        .update({ sent_at: new Date().toISOString() }).eq('episode_id', episode.episode_id);
      if (updateError) throw updateError;
      sent++;
    }
    return res.status(200).json({ checked: items.length, sent });
  } catch (error) {
    console.error('Inventory alert failed:', error.message || error);
    return res.status(500).json({ error: 'Inventory alert failed' });
  }
}

