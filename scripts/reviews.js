/**
 * Publishes approved reviews on the homepage.
 *   npm run reviews:build   rebuild public/index.html from content/reviews.json
 *   npm run reviews:sync    first refresh content/reviews.json from Supabase (approved reviews only)
 * Sync reads SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from .env.local. It never writes to Supabase.
 * Nothing is live until the changed files are committed and pushed to main.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { createClient } from '@supabase/supabase-js';
import { applyReviews, checkReviews, keepPurchaseMonths, toPublicReview } from './reviews-html.js';

const DATA = new URL('../content/reviews.json', import.meta.url);
const PAGE = new URL('../public/index.html', import.meta.url);

async function fetchApproved() {
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('Add SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to .env.local first (see SETUP.md, Reviews).');
  }
  const supabase = createClient(SUPABASE_URL.trim(), SUPABASE_SERVICE_ROLE_KEY.trim());
  const { data: approved, error } = await supabase.from('reviews')
    .select('rating, title, body, display_name, created_at, verified_purchase')
    .eq('status', 'approved')
    .order('created_at', { ascending: false });
  if (error) throw new Error(`Could not read reviews: ${error.message}`);

  const { data: waiting, error: waitingError } = await supabase.from('reviews').select('rating, status').neq('status', 'approved');
  if (waitingError) throw new Error(`Could not read reviews: ${waitingError.message}`);
  for (const status of ['pending', 'rejected']) {
    const ratings = waiting.filter((row) => row.status === status).map((row) => row.rating);
    if (ratings.length) console.log(`Not published: ${ratings.length} ${status} (ratings: ${ratings.join(', ')}).`);
  }
  return approved.map(toPublicReview);
}

try {
  if (process.argv.includes('--sync')) {
    const fresh = checkReviews(keepPurchaseMonths(await fetchApproved(), JSON.parse(await readFile(DATA, 'utf8'))));
    await writeFile(DATA, `${JSON.stringify(fresh, null, 2)}\n`);
  }
  const reviews = JSON.parse(await readFile(DATA, 'utf8'));
  await writeFile(PAGE, applyReviews(await readFile(PAGE, 'utf8'), reviews));
  console.log(`Homepage now shows ${reviews.length} approved review${reviews.length === 1 ? '' : 's'}.`);
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
