/**
 * Sentimo Shipping Waitlist
 * A dialog for shoppers in countries we don't ship to. It links to the custom order form
 * (/custom-order), or adds their email and country to the Resend mailing list through /api/subscribe.
 * Opened from the ship-to dropdowns (shipping.js) and any link to #shipping-waitlist.
 */
(function () {
  'use strict';

  const HASH = '#shipping-waitlist';
  // Every other country (ISO 3166-1 alpha-2). US, CA and GB are left out because we ship there.
  const CODES = (
    'AF AL DZ AD AO AG AR AM AW AU AT AZ BS BH BD BB BY BE BZ BJ BM BT BO BA BW BR BN BG BF BI KH CM CV KY CF TD CL CN ' +
    'CO KM CG CD CR CI HR CU CW CY CZ DK DJ DM DO EC EG SV GQ ER EE SZ ET FO FJ FI FR GF PF GA GM GE DE GH GI GR GL GD ' +
    'GP GT GG GN GW GY HT HN HK HU IS IN ID IR IQ IE IM IL IT JM JP JE JO KZ KE KI KP KR XK KW KG LA LV LB LS LR LY LI ' +
    'LT LU MO MG MW MY MV ML MT MH MQ MR MU MX FM MD MC MN ME MA MZ MM NA NR NP NL NC NZ NI NE NG MK NO OM PK PW PS PA PG ' +
    'PY PE PH PL PT QA RE RO RU RW KN LC VC WS SM ST SA SN RS SC SL SG SX SK SI SB SO ZA SS ES LK SD SR SE CH SY TW TJ ' +
    'TZ TH TL TG TO TT TN TR TM TC TV UG UA AE UY UZ VU VA VE VN VG YE ZM ZW'
  ).split(' ');

  let dialog = null;
  let sending = false;

  function build() {
    dialog = document.createElement('dialog');
    dialog.id = 'ship-waitlist';
    dialog.className = 'ship-waitlist max-w-[26rem] rounded-2xl border border-gray-100 dark:border-gray-700 bg-surface-light dark:bg-surface-dark p-6 text-text-main-light dark:text-text-main-dark shadow-2xl';
    dialog.setAttribute('aria-labelledby', 'ship-waitlist-title');
    dialog.setAttribute('aria-describedby', 'ship-waitlist-desc');
    dialog.innerHTML = `
      <button type="button" data-waitlist-close class="absolute right-3 top-3 px-2 text-2xl leading-none text-text-muted-light hover:text-primary-ink dark:text-text-muted-dark" aria-label="Close">&times;</button>
      <h3 id="ship-waitlist-title" class="pr-6 text-xl font-bold leading-tight">Not in these countries?</h3>
      <p id="ship-waitlist-desc" class="mt-2 text-sm text-text-muted-light dark:text-text-muted-dark">We currently ship to the US, Canada, and the UK. You can still request a custom order, and we’ll email you a quote.</p>
      <a data-waitlist-custom href="/custom-order" class="mt-4 inline-flex w-full items-center justify-center rounded-full bg-primary px-6 py-3 font-bold text-on-primary transition-colors hover:bg-primary-hover">Request a custom order</a>
      <p data-waitlist-or class="mt-5 border-t border-gray-100 pt-4 text-sm text-text-muted-light dark:border-gray-700 dark:text-text-muted-dark">Or join our mailing list and we’ll email you when regular shipping to your country is available.</p>
      <form class="mt-4 space-y-3">
        <div>
          <label for="ship-waitlist-country" class="mb-1 block text-sm font-bold">Country</label>
          <select id="ship-waitlist-country" required autocomplete="country" class="w-full rounded-xl border-2 border-gray-200 dark:border-gray-700 bg-surface-light dark:bg-surface-dark px-3 py-2.5 text-base focus:border-primary focus:ring-primary">
            <option value="">Choose your country</option>
          </select>
        </div>
        <div>
          <label for="ship-waitlist-email" class="mb-1 block text-sm font-bold">Email</label>
          <input id="ship-waitlist-email" type="email" required maxlength="254" autocomplete="email" placeholder="you@example.com" class="w-full rounded-xl border-2 border-gray-200 dark:border-gray-700 bg-surface-light dark:bg-surface-dark px-3 py-2.5 text-base focus:border-primary focus:ring-primary" />
        </div>
        <p data-waitlist-error class="hidden text-sm text-red-500" role="alert"></p>
        <button type="submit" class="inline-flex w-full items-center justify-center rounded-full border-2 border-primary px-6 py-2.5 font-bold text-primary-ink transition-colors hover:bg-accent-pink disabled:opacity-50 dark:text-primary dark:hover:bg-primary/10">Join our mailing list</button>
        <p class="text-center text-xs text-text-muted-light dark:text-text-muted-dark">You may also get occasional Sentimo updates. Unsubscribe anytime. See our <a href="/privacy.html" class="text-primary-ink hover:underline">Privacy Policy</a>.</p>
      </form>
      <div data-waitlist-done class="hidden">
        <p data-waitlist-done-text class="mt-2 text-sm" role="status"></p>
        <button type="button" data-waitlist-close class="mt-4 inline-flex w-full items-center justify-center rounded-full bg-primary px-6 py-3 font-bold text-on-primary transition-colors hover:bg-primary-hover">Done</button>
      </div>`;

    const names = typeof Intl !== 'undefined' && Intl.DisplayNames ? new Intl.DisplayNames(['en'], { type: 'region' }) : null;
    const select = dialog.querySelector('select');
    CODES.map((code) => ({ code, name: names ? names.of(code) : code }))
      .sort((a, b) => a.name.localeCompare(b.name))
      .forEach(({ code, name }) => select.add(new Option(name, code)));

    dialog.querySelectorAll('[data-waitlist-close]').forEach((btn) => btn.addEventListener('click', () => dialog.close()));
    // A press on the backdrop targets the dialog itself, outside its box.
    dialog.addEventListener('mousedown', (event) => {
      if (event.target !== dialog) return;
      const box = dialog.getBoundingClientRect();
      const inside = event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
      if (!inside) dialog.close();
    });
    // Keep Escape and Tab from also reaching the cart drawer underneath.
    dialog.addEventListener('keydown', (event) => event.stopPropagation());
    dialog.querySelector('form').addEventListener('submit', submit);
    document.body.appendChild(dialog);
  }

  async function submit(event) {
    event.preventDefault();
    if (sending) return;
    const select = dialog.querySelector('select');
    const button = dialog.querySelector('button[type="submit"]');
    const errorEl = dialog.querySelector('[data-waitlist-error]');
    const country = select.value;
    const countryName = select.selectedOptions[0].textContent;

    sending = true;
    button.disabled = true;
    button.textContent = 'Joining...';
    errorEl.classList.add('hidden');
    try {
      const response = await fetch('/api/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: dialog.querySelector('input').value.trim(), country }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || '');
      if (typeof window.gtag === 'function') window.gtag('event', 'shipping_waitlist_joined', { country });
      dialog.querySelector('form').classList.add('hidden');
      dialog.querySelectorAll('#ship-waitlist-desc, [data-waitlist-custom], [data-waitlist-or]').forEach((node) => node.classList.add('hidden'));
      dialog.querySelector('#ship-waitlist-title').textContent = 'You’re on the list';
      const done = dialog.querySelector('[data-waitlist-done]');
      done.classList.remove('hidden');
      dialog.querySelector('[data-waitlist-done-text]').textContent = `Thanks for joining. We’ll email you when shipping to your country (${countryName}) is available.`;
      done.querySelector('button').focus();
    } catch (err) {
      // fetch() rejects with a TypeError when the network is down.
      errorEl.textContent = (!(err instanceof TypeError) && err.message) || 'We couldn’t add you to the list. Please try again.';
      errorEl.classList.remove('hidden');
    } finally {
      sending = false;
      button.disabled = false;
      button.textContent = 'Join our mailing list';
    }
  }

  // `country` preselects the visitor's country when we don't ship there.
  function open({ country } = {}) {
    if (!dialog) build();
    if (dialog.open) return;
    const select = dialog.querySelector('select');
    if (!select.value && CODES.includes(country)) select.value = country;
    dialog.showModal();
  }

  function openFromHash() {
    if (window.location.hash !== HASH) return;
    open({ country: window.SentimoShipping?.detectedCountry() });
    // Clear the hash so the same link works again.
    history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  window.SentimoShippingWaitlist = { open, codes: CODES };
  window.addEventListener('hashchange', openFromHash);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', openFromHash);
  else openFromHash();
})();
