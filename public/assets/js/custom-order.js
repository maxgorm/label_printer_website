/**
 * Sentimo Custom Order Form (/custom-order)
 * Lets shoppers list the products they want and where to send them; /api/custom-order emails
 * the request to support for a quote. Products, prices, and limits come from the cart's
 * catalog (cart.js), and anything already in the cart is filled in. The cart is not changed.
 */
(function () {
  'use strict';

  const form = document.getElementById('custom-order-form');
  const cart = window.SentimoCart;
  if (!form || !cart) return;

  const { catalog, formatCents } = cart;
  const productList = document.getElementById('custom-products');
  const linesEl = document.getElementById('custom-lines');
  const emptyEl = document.getElementById('custom-empty');
  const totalRow = document.getElementById('custom-total-row');
  const totalEl = document.getElementById('custom-total');
  const statusEl = document.getElementById('custom-status');
  const errorEl = document.getElementById('custom-error');
  const submitBtn = document.getElementById('custom-submit');
  const countrySelect = document.getElementById('custom-country');
  const MAX_PRINTER_LINES = 6; // Same as api/_cart.js.

  // lines: [{ type, key, colors?, quantity }], where `key` is the product, paper bundle, or book variant.
  const lines = [];
  let sending = false;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function track(name, data) {
    if (typeof window.gtag === 'function') window.gtag('event', name, data);
  }

  // ===================== PRODUCTS =====================
  const GROUPS = { printer: catalog.products, paper: catalog.paper, book: catalog.books };
  const PRINTER_DETAILS = {
    single: { detail: '1 printer + starter kit', image: '/assets/cutouts/printer-pink.webp' },
    duo: { detail: '2 printers + starter kits', image: '/assets/cutouts/printer-white.webp' },
    holiday: { detail: '2 printers + starter kits, 8 paper rolls, 2 Memory Books' },
  };
  const PRODUCTS = Object.entries(GROUPS).flatMap(([type, group]) => Object.entries(group)
    .map(([key, entry]) => ({ type, key, ...entry, ...(type === 'printer' ? PRINTER_DETAILS[key] : {}) })));
  // Requests are quoted by hand, so sold-out products are labelled but can still be asked for.
  function soldOut({ type, key }) {
    if (type === 'paper') return !cart.stock.paper(key);
    if (type === 'book') return !cart.stock.book(key);
    return Object.keys(catalog.colors).every((color) => cart.stock.printers(color) === 0);
  }
  const productFor = (line) => PRODUCTS.find((p) => p.type === line.type && p.key === line.key);
  const printerLines = () => lines.filter((line) => line.type === 'printer');

  // How many more of a product fit in one request.
  function roomFor(product) {
    if (product.type === 'printer') {
      return catalog.maxPrinterPackages - printerLines().reduce((sum, line) => sum + line.quantity, 0);
    }
    const existing = lines.find((line) => line.type === product.type && line.key === product.key);
    const max = product.type === 'book' ? catalog.maxBooksPerVariant : catalog.maxPaperPerBundle;
    return max - (existing?.quantity || 0);
  }

  function canAdd(product) {
    return roomFor(product) > 0 && (product.type !== 'printer' || printerLines().length < MAX_PRINTER_LINES);
  }

  // Every printer gets its own line, since each has its own colors.
  function addLine(product, { colors, quantity = 1 } = {}) {
    if (!canAdd(product)) return;
    const amount = Math.min(quantity, roomFor(product));
    const existing = product.type !== 'printer' &&
      lines.find((line) => line.type === product.type && line.key === product.key);
    if (existing) {
      existing.quantity += amount;
      return;
    }
    const line = { type: product.type, key: product.key, quantity: amount };
    if (product.type === 'printer') line.colors = colors ? [...colors] : ['pink', 'white'].slice(0, product.printerCount);
    lines.push(line);
  }

  const addButtons = PRODUCTS.map((product) => {
    const li = el('li', 'flex items-center gap-3 rounded-lg border border-gray-200 p-3');
    const img = el('img', 'h-14 w-14 flex-shrink-0 object-contain');
    img.src = product.image;
    img.alt = '';
    const text = el('div', 'min-w-0 flex-1');
    text.append(
      el('p', 'font-bold text-sm leading-snug', product.name),
      el('p', 'text-xs text-text-muted-light', product.detail),
      el('p', 'mt-0.5 text-sm font-bold text-primary-ink', formatCents(product.priceCents)),
    );
    const button = el('button', 'flex-shrink-0 rounded-full bg-primary px-4 py-2 text-sm font-bold text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-40', 'Add');
    button.type = 'button';
    button.setAttribute('aria-label', `Add ${product.name}, ${formatCents(product.priceCents)}`);
    button.addEventListener('click', () => {
      addLine(product);
      statusEl.textContent = `${product.name} added to your request.`;
      showError('');
      render();
    });
    const stockTag = el('p', 'hidden text-xs font-bold text-text-muted-light', 'Out of stock right now');
    text.append(stockTag);
    li.append(img, text, button);
    productList.appendChild(li);
    return { product, button, stockTag };
  });

  // ===================== CHOSEN PRODUCTS =====================
  function colorSelect(line, index, label) {
    const select = el('select', 'rounded-lg border-gray-200 bg-surface-light py-1.5 pl-3 pr-8 text-sm focus:border-primary focus:ring-primary');
    select.setAttribute('aria-label', label);
    Object.entries(catalog.colors).forEach(([value, name]) => select.add(new Option(cart.stock.printers(value) ? name : `${name} (out of stock)`, value)));
    select.value = line.colors[index];
    select.addEventListener('change', () => { line.colors[index] = select.value; });
    return select;
  }

  // `focusName` keeps keyboard focus on the same control after the list is redrawn.
  function controlButton(text, label, focusName, className, onClick) {
    const button = el('button', className, text);
    button.type = 'button';
    button.setAttribute('aria-label', label);
    button.dataset.focus = focusName;
    button.addEventListener('click', onClick);
    return button;
  }

  function setQuantity(line, quantity, focusName) {
    const product = productFor(line);
    if (quantity <= 0) {
      lines.splice(lines.indexOf(line), 1);
      statusEl.textContent = `${product.name} removed from your request.`;
    } else {
      line.quantity = quantity;
      statusEl.textContent = `${product.name}: ${quantity}.`;
    }
    render();
    const target = linesEl.querySelector(`[data-focus="${focusName}"]:not(:disabled)`) ||
      addButtons.find(({ button }) => !button.disabled)?.button;
    target?.focus({ preventScroll: true });
  }

  function renderLine(line, index) {
    const product = productFor(line);
    const li = el('li', 'py-4');
    const top = el('div', 'flex items-start justify-between gap-3');
    top.append(
      el('p', 'font-bold text-sm', product.name),
      el('p', 'text-sm font-bold', formatCents(product.priceCents * line.quantity)),
    );
    const controls = el('div', 'mt-2 flex flex-wrap items-center gap-x-3 gap-y-2');
    (line.colors || []).forEach((color, i) => {
      controls.appendChild(colorSelect(line, i, line.colors.length > 1 ? `${product.name}, printer ${i + 1} color` : `${product.name} color`));
    });
    const stepClass = 'px-3 py-1.5 text-base font-bold leading-none hover:bg-primary/10 disabled:opacity-40';
    const stepper = el('div', 'flex items-center overflow-hidden rounded-full border border-gray-200 bg-surface-light');
    stepper.setAttribute('role', 'group');
    stepper.setAttribute('aria-label', `${product.name} quantity`);
    const minus = controlButton('−', `Remove one ${product.name}`, `minus-${index}`, stepClass,
      () => setQuantity(line, line.quantity - 1, `minus-${index}`));
    const plus = controlButton('+', `Add one more ${product.name}`, `plus-${index}`, stepClass,
      () => setQuantity(line, line.quantity + 1, `plus-${index}`));
    plus.disabled = roomFor(product) <= 0;
    stepper.append(minus, el('span', 'min-w-[1.75rem] text-center text-sm font-bold', String(line.quantity)), plus);
    const remove = controlButton('Remove', `Remove ${product.name} from your request`, `remove-${index}`,
      'ml-auto text-xs font-medium text-text-muted-light underline underline-offset-2 hover:text-primary-ink',
      () => setQuantity(line, 0, `remove-${index}`));
    controls.append(stepper, remove);
    li.append(top, controls);
    return li;
  }

  function render() {
    linesEl.replaceChildren(...lines.map(renderLine));
    const empty = lines.length === 0;
    emptyEl.classList.toggle('hidden', !empty);
    linesEl.classList.toggle('hidden', empty);
    totalRow.classList.toggle('hidden', empty);
    totalEl.textContent = formatCents(lines.reduce((sum, line) => sum + productFor(line).priceCents * line.quantity, 0));
    addButtons.forEach(({ product, button, stockTag }) => {
      button.disabled = !canAdd(product);
      stockTag.classList.toggle('hidden', !soldOut(product));
    });
  }

  // Start with what is already in the cart. The discounted add-on pack becomes a normal one.
  const addon = cart.addon();
  [...cart.items(), ...(addon ? [{ type: 'paper', bundle: addon, quantity: 1 }] : [])].forEach((item) => {
    const product = PRODUCTS.find((p) => p.type === item.type && p.key === (item.product || item.bundle || item.variant));
    if (product) addLine(product, item);
  });
  render();
  cart.onChange(render);

  // ===================== COUNTRY =====================
  const names = typeof Intl !== 'undefined' && Intl.DisplayNames ? new Intl.DisplayNames(['en'], { type: 'region' }) : null;
  const codes = ['US', 'CA', 'GB', ...(window.SentimoShippingWaitlist?.codes || [])];
  codes.map((code) => ({ code, name: names ? names.of(code) : code }))
    .sort((a, b) => a.name.localeCompare(b.name))
    .forEach(({ code, name }) => countrySelect.add(new Option(name, code)));
  fetch('/api/geo')
    .then((response) => (response.ok ? response.json() : null))
    .then((data) => { if (!countrySelect.value && codes.includes(data?.country)) countrySelect.value = data.country; })
    .catch(() => {});

  // ===================== SUBMIT =====================
  function showError(message) {
    errorEl.textContent = message;
    errorEl.classList.toggle('hidden', !message);
  }

  function payload() {
    const value = (name) => form.elements[name].value.trim();
    return {
      name: value('name'),
      email: value('email'),
      address: {
        line1: value('line1'),
        line2: value('line2'),
        city: value('city'),
        region: value('region'),
        postal_code: value('postal_code'),
        country: value('country'),
      },
      items: lines.map(({ type, key, colors, quantity }) => {
        if (type === 'printer') return { type, product: key, colors, quantity };
        return type === 'book' ? { type, variant: key, quantity } : { type, bundle: key, quantity };
      }),
      notes: value('notes'),
      website: value('website'),
    };
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (sending) return;
    if (!lines.length) {
      showError('Please add at least one product.');
      return;
    }
    showError('');
    sending = true;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Sending...';
    const body = payload();
    try {
      const response = await fetch('/api/custom-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) throw new Error(data.error || '');
      track('custom_order_requested', { country: body.address.country, items: lines.reduce((sum, line) => sum + line.quantity, 0) });
      document.getElementById('custom-order-view').classList.add('hidden');
      document.getElementById('custom-done-email').textContent = body.email;
      const done = document.getElementById('custom-done-view');
      done.classList.remove('hidden');
      window.scrollTo(0, 0);
      done.focus({ preventScroll: true });
    } catch (err) {
      // fetch() rejects with a TypeError when the network is down.
      showError((!(err instanceof TypeError) && err.message) || 'We couldn’t send your request. Please try again, or email us at support@sentimonotes.com.');
    } finally {
      sending = false;
      submitBtn.disabled = false;
      submitBtn.textContent = 'Request a quote';
    }
  });
})();
