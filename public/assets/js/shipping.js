/**
 * Sentimo Shipping Destination
 * Fills every <select data-ship-country>, keeps them in sync, and quotes shipping for the chosen country.
 * Rates here are display only; /api/create-checkout sets the real shipping price (api/_config.js).
 */
(function () {
  'use strict';

  const US_FLAT_CENTS = 499;
  const US_FREE_THRESHOLD_CENTS = 2500;
  const COUNTRIES = {
    US: { name: 'United States', cents: null },
    CA: { name: 'Canada', cents: 1499 },
    MX: { name: 'Mexico', cents: 1999 },
    GB: { name: 'United Kingdom', cents: 1999 },
  };
  // Last dropdown option. It opens the mailing list dialog and is never a destination.
  const WAITLIST = 'waitlist';
  const STORAGE_KEY = 'sentimo-ship-country';
  const listeners = [];
  const selects = document.querySelectorAll('select[data-ship-country]');

  function formatCents(cents) {
    return '$' + (cents / 100).toFixed(2);
  }

  function savedCountry() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return saved && COUNTRIES[saved] ? saved : null;
    } catch (err) {
      return null; // Storage can be blocked.
    }
  }

  // US unless the shopper picked a country before. /api/geo may preselect one below.
  let country = savedCountry() || 'US';
  let chosenByShopper = Boolean(savedCountry());
  let detected = null;

  function setCountry(code, { remember }) {
    if (!COUNTRIES[code] || code === country) return;
    country = code;
    if (remember) {
      chosenByShopper = true;
      try {
        localStorage.setItem(STORAGE_KEY, code);
      } catch (err) {
        // Not remembered across visits; the choice still applies on this page.
      }
    }
    selects.forEach((select) => { select.value = code; });
    listeners.forEach((fn) => fn(code));
  }

  selects.forEach((select) => {
    Object.entries(COUNTRIES).forEach(([code, { name, cents }]) => {
      const option = document.createElement('option');
      option.value = code;
      option.textContent = cents === null ? name : `${name} (${formatCents(cents)} shipping)`;
      select.appendChild(option);
    });
    select.add(new Option('Not in these countries? Join our mailing list', WAITLIST));
    select.value = country;
    select.addEventListener('change', () => {
      if (select.value === WAITLIST) {
        select.value = country;
        window.SentimoShippingWaitlist?.open({ country: detected });
        return;
      }
      setCountry(select.value, { remember: true });
    });
  });

  // Preselect from the visitor's IP country (no location prompt). Countries we
  // don't ship to, and any failure, leave the US selected. The mailing list
  // dialog also uses the detected country.
  if (!chosenByShopper && selects.length) {
    fetch('/api/geo')
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        detected = data?.country || null;
        if (!chosenByShopper && data?.country) setCountry(data.country, { remember: false });
      })
      .catch(() => {});
  }

  window.SentimoShipping = {
    country: () => country,
    detectedCountry: () => detected,
    countryName: () => COUNTRIES[country].name,
    isInternational: () => country !== 'US',
    deliveryLabel: () => (country === 'US' ? '2-5 days' : '5-14 days'),
    // Shipping for an order to the chosen country: { cents, international }.
    quote({ subtotalCents }) {
      if (country !== 'US') return { cents: COUNTRIES[country].cents, international: true };
      return { cents: subtotalCents >= US_FREE_THRESHOLD_CENTS ? 0 : US_FLAT_CENTS, international: false };
    },
    onChange(fn) {
      listeners.push(fn);
    },
    formatCents,
  };
})();
