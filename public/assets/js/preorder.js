/**
 * Sentimo Order Form
 * Handles: set (Single or Duo-Pack), colors, the Holiday Bundle upgrade, quantity, sale pricing, the shipping
 * line for the chosen country, the "Make it yours" accessories (sticker paper and Memory Books),
 * and the add-to-cart button with the live total. cart.js handles the cart, checkout, the paper add-on offer, and Stripe.
 */
(function () {
  'use strict';

  const cart = window.SentimoCart;
  if (!cart) return;
  const CATALOG = cart.catalog;
  const fmt = cart.formatCents;

  const $ = (id) => document.getElementById(id);
  const orderTitle = $('order-title');
  const orderSubtitle = $('order-subtitle');
  const priceCurrent = $('price-current');
  const priceOriginal = $('price-original');
  const priceSave = $('price-save');
  const saleBadge = $('sale-badge');
  const saleEnds = $('sale-ends');
  const shippingNote = $('order-shipping-note');
  const dutiesNote = $('order-duties-note');
  const quantityLabel = $('quantity-label');
  const qtyDisplay = $('quantity-display');
  const preorderBtn = $('preorder-btn');
  const refillsPanel = $('paper');
  const refillsCount = $('refills-count');
  const paperOnlyBtn = $('paper-only-btn');
  const productOptions = document.querySelectorAll('[data-product-option]');
  const productRadios = document.querySelectorAll('input[name="product"]');
  const colorPickers = document.querySelectorAll('.color-picker');
  const colorOptions = document.querySelectorAll('[data-color-option]');
  const colorRadios = document.querySelectorAll('.color-radio');
  const refillOptions = document.querySelectorAll('[data-refill]');
  const refillBoxes = document.querySelectorAll('.refill-checkbox');
  const ctaLabels = document.querySelectorAll('[data-cta-label]');
  const bookOptions = document.querySelectorAll('[data-book]');
  const booksCount = $('books-count');
  const perOrderNote = $('accessories-per-order');
  const colorNote = $('color-stock-note');

  const MIN_QTY = 1;
  const MAX_QTY = CATALOG.maxPrinterPackages;
  const COPY = {
    single: {
      title: 'The Sentimo Single',
      subtitle: 'One printer the whole family can send notes to.',
      cta: 'Add Single to Cart',
      quantity: 'Quantity',
      contentName: 'Sentimo Single Printer',
    },
    duo: {
      title: 'The Sentimo Duo Pack',
      subtitle: 'One for you. One for someone you love.',
      cta: 'Add Duo-Pack to Cart',
      quantity: 'Quantity of sets',
      contentName: 'Sentimo 2-Pack',
    },
  };
  // The upgrade keeps the duo's copy and changes only the button.
  COPY.holiday = { ...COPY.duo, cta: 'Add Holiday Bundle to Cart', contentName: 'Sentimo Holiday Bundle' };

  // Start from what the markup checks: the Duo-Pack in pink and white.
  let selectedProduct = document.querySelector('input[name="product"]:checked')?.value || 'duo';
  const selectedColors = [0, 1].map((i) => document.querySelector(`input[name="printer-color-${i}"]:checked`)?.value || null);
  let quantity = 1;
  let bundleOn = false;

  // What the form is selling: the chosen set, or the Holiday Bundle in place of the duo.
  function purchaseKey() {
    return bundleOn ? 'holiday' : selectedProduct;
  }

  // ===================== ANALYTICS =====================
  function trackEvent(eventName, data) {
    if (typeof window.gtag === 'function') window.gtag('event', eventName, data);
    if (window.location.hostname === 'localhost') console.log('[Analytics]', eventName, data);
  }

  trackEvent('page_view_preorder', { page: 'preorder' });

  // Meta ViewContent: once per page load, when the order section is actually seen.
  // IDs are the same product slugs the server uses for Stripe orders and Purchase events.
  const orderSection = $('reserve');
  if (orderSection && 'IntersectionObserver' in window) {
    const viewObserver = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      viewObserver.disconnect();
      const product = CATALOG.products[purchaseKey()];
      window.SentimoTrack?.track('ViewContent', {
        content_ids: [product.slug],
        content_name: COPY[purchaseKey()].contentName,
        content_type: 'product',
        contents: [{ id: product.slug, quantity: 1 }],
        value: product.priceCents / 100,
        currency: 'USD',
      });
    }, { threshold: 0.3 });
    viewObserver.observe(orderSection);
  }

  // ===================== SET, PRICE, COLORS =====================
  function requiredColorCount() {
    return CATALOG.products[selectedProduct].printerCount;
  }

  function hasCompleteColorSelection() {
    return selectedColors.slice(0, requiredColorCount()).every(Boolean);
  }

  // Static markup shows the sale prices; the catalog switches to the regular ones when the sale ends.
  document.querySelectorAll('[data-option-price]').forEach((el) => {
    el.textContent = fmt(CATALOG.products[el.dataset.optionPrice].priceCents);
  });

  function renderProduct() {
    const product = CATALOG.products[selectedProduct];
    const copy = COPY[selectedProduct];
    if (orderTitle) orderTitle.textContent = copy.title;
    if (orderSubtitle) orderSubtitle.textContent = copy.subtitle;
    if (quantityLabel) quantityLabel.textContent = copy.quantity;
    if (priceCurrent) priceCurrent.textContent = fmt(CATALOG.products[purchaseKey()].priceCents);
    // For the bundle, compare with the combined regular prices of its parts. That is a value,
    // not a former price, so it is not struck through.
    const compareCents = (product.originalCents || product.priceCents) + (bundleOn ? includedValueCents() : 0);
    // After the sale there is no former price to show, except the bundle's combined value.
    const hasSaving = compareCents > CATALOG.products[purchaseKey()].priceCents;
    priceOriginal?.classList.toggle('hidden', !hasSaving);
    saleBadge?.classList.toggle('hidden', !hasSaving);
    if (priceOriginal) {
      priceOriginal.textContent = fmt(compareCents) + (bundleOn ? ' value' : '');
      priceOriginal.classList.toggle('line-through', !bundleOn);
    }
    if (priceSave) {
      const saveCents = compareCents - CATALOG.products[purchaseKey()].priceCents;
      priceSave.textContent = `Save ${saveCents % 100 === 0 ? '$' + saveCents / 100 : fmt(saveCents)}`;
    }
    if (saleEnds) saleEnds.textContent = CATALOG.saleEndsLabel ? ` · ends ${CATALOG.saleEndsLabel}` : '';
    productOptions.forEach((option) => {
      option.classList.toggle('is-selected', option.dataset.productOption === selectedProduct);
    });
    renderColors();
  }

  // How many of a color this picker can still choose from, after the other picker's choice.
  function leftFor(color, index) {
    const other = 1 - index;
    const taken = other < requiredColorCount() && selectedColors[other] === color ? 1 : 0;
    return cart.stock.printers(color) - taken;
  }

  // Move a picker off a color that has run out, to one the other picker isn't using if possible.
  function replaceSoldOutColors() {
    for (let index = requiredColorCount() - 1; index >= 0; index--) {
      if (selectedColors[index] && leftFor(selectedColors[index], index) > 0) continue;
      const choices = Object.keys(CATALOG.colors).filter((color) => leftFor(color, index) > 0);
      selectedColors[index] = choices.find((color) => !selectedColors.includes(color)) || choices[0] || null;
    }
    colorRadios.forEach((radio) => {
      radio.checked = selectedColors[Number(radio.dataset.printerIndex)] === radio.value;
    });
  }

  // Only what stops an order or limits a choice. A sold-out color explains itself in a bubble.
  function colorStockMessage() {
    const inStock = Object.keys(CATALOG.colors).filter((color) => cart.stock.printers(color) > 0);
    if (!inStock.length) return 'Our printers are out of stock right now. Please check back soon.';
    const parts = [];
    if (!hasCompleteColorSelection()) {
      parts.push('There aren’t enough printers left for a Duo-Pack, but the Single is still available.');
    } else if (requiredColorCount() === 2) {
      const last = inStock.find((color) => cart.stock.printers(color) === 1 && selectedColors.includes(color));
      if (last) parts.push(`Only 1 ${CATALOG.colors[last].toLowerCase()} printer is left, so it can be one of your two.`);
    }
    return parts.join(' ');
  }

  function renderColors() {
    replaceSoldOutColors();
    const requiredCount = requiredColorCount();
    colorPickers.forEach((picker, index) => {
      const visible = index < requiredCount;
      picker.classList.toggle('hidden', !visible);
      picker.setAttribute('aria-hidden', String(!visible));
    });
    colorOptions.forEach((option) => {
      const index = Number(option.dataset.printerIndex);
      const color = option.dataset.colorOption;
      const soldOut = cart.stock.printers(color) === 0;
      const unavailable = leftFor(color, index) <= 0;
      option.classList.toggle('is-selected', selectedColors[index] === color);
      option.classList.toggle('is-out', unavailable);
      option.title = soldOut ? '' : CATALOG.colors[color]; // The bubble replaces the browser's tooltip.
      option.querySelector('input').disabled = unavailable;
      option.querySelector('[data-sold-out]').classList.toggle('hidden', !soldOut);
    });
    if (colorNote) {
      const message = colorStockMessage();
      if (colorNote.textContent !== message) colorNote.textContent = message;
      colorNote.classList.toggle('hidden', !message);
    }
    document.querySelectorAll('[data-color-name]').forEach((el) => {
      const color = selectedColors[Number(el.dataset.colorName)];
      el.textContent = color ? `· ${CATALOG.colors[color]}` : '';
    });
    renderCta();
  }

  productRadios.forEach((radio) => {
    radio.addEventListener('change', () => {
      if (!radio.checked) return;
      selectedProduct = radio.value;
      if (selectedProduct !== 'duo') setBundle(false, 'switched_set');
      renderProduct();
      renderBundle();
    });
  });

  // Hovering over or tapping a sold-out color shows a bubble above it.
  const soldOutTip = $('sold-out-tip');
  function hideSoldOutTip() {
    soldOutTip?.classList.add('hidden');
  }
  function showSoldOutTip(option) {
    const color = option.dataset.colorOption;
    if (!soldOutTip || cart.stock.printers(color) > 0) return;
    soldOutTip.textContent = `${CATALOG.colors[color]} printers are sold out, but they’ll be back in stock soon.`;
    soldOutTip.classList.remove('hidden');
    // Centered over the color, without leaving the color section.
    const area = soldOutTip.parentElement.getBoundingClientRect();
    const tile = option.getBoundingClientRect();
    const center = tile.left - area.left + tile.width / 2;
    const left = Math.max(0, Math.min(area.width - soldOutTip.offsetWidth, center - soldOutTip.offsetWidth / 2));
    soldOutTip.style.left = `${left}px`;
    soldOutTip.style.top = `${tile.top - area.top - soldOutTip.offsetHeight - 10}px`;
    soldOutTip.style.setProperty('--tip-arrow', `${center - left}px`);
  }
  colorOptions.forEach((option) => {
    option.addEventListener('pointerenter', (event) => { if (event.pointerType === 'mouse') showSoldOutTip(option); });
    option.addEventListener('pointerleave', (event) => { if (event.pointerType === 'mouse') hideSoldOutTip(); });
    option.addEventListener('click', () => showSoldOutTip(option));
  });
  document.addEventListener('pointerdown', (event) => {
    if (!event.target.closest?.('.color-option.is-out')) hideSoldOutTip();
  });
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') hideSoldOutTip(); });

  colorRadios.forEach((radio) => {
    radio.addEventListener('change', () => {
      selectedColors[Number(radio.dataset.printerIndex)] = radio.value;
      renderColors();
      renderBundle();
    });
  });

  // Hero, nav, and sticky-bar buttons ("Get the 2-Pack for $49.99"): show the live 2-pack price
  // (it changes when the sale ends) and select that option in the order form when clicked.
  document.querySelectorAll('[data-duo-price]').forEach((el) => {
    el.textContent = fmt(CATALOG.products.duo.priceCents);
  });
  document.querySelectorAll('[data-select-product]').forEach((el) => {
    el.addEventListener('click', () => {
      const radio = document.querySelector(`input[name="product"][value="${el.dataset.selectProduct}"]`);
      if (radio && !radio.checked) {
        radio.checked = true;
        radio.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
  });

  // ===================== QUANTITY =====================
  function setQuantity(next) {
    quantity = Math.max(MIN_QTY, Math.min(MAX_QTY, next));
    if (qtyDisplay) qtyDisplay.textContent = String(quantity);
    renderIncluded();
    renderCta();
  }

  $('qty-minus')?.addEventListener('click', () => setQuantity(quantity - 1));
  $('qty-plus')?.addEventListener('click', () => setQuantity(quantity + 1));

  // ===================== SHIPPING LINE =====================
  // Printer orders always clear the US free-shipping threshold.
  function renderShipping() {
    const ship = window.SentimoShipping;
    if (!shippingNote || !ship) return;
    const international = ship.isInternational();
    shippingNote.textContent = international
      ? `${fmt(ship.quote({ subtotalCents: 0 }).cents)} shipping to ${ship.countryName()} · Delivered in ${ship.deliveryLabel()}`
      : `Free U.S. shipping · Delivered in ${ship.deliveryLabel()}`;
    dutiesNote?.classList.toggle('hidden', !international);
  }

  window.SentimoShipping?.onChange(renderShipping);
  renderShipping();

  // ===================== STICKER PAPER =====================
  const refillQty = {};
  refillOptions.forEach((option) => { refillQty[option.dataset.refill] = 1; });

  // Checked packs as [{ bundle, quantity }].
  function checkedRefills() {
    return Array.from(refillBoxes).filter((box) => box.checked).map((box) => ({ bundle: box.value, quantity: refillQty[box.value] }));
  }

  function paperCents(lines) {
    return lines.reduce((sum, line) => sum + CATALOG.paper[line.bundle].priceCents * line.quantity, 0);
  }

  // Each row shows the full price of its packs (the discounted pack is only offered at checkout).
  function renderRefills() {
    refillBoxes.forEach((box) => {
      box.disabled = !cart.stock.paper(box.value);
      if (box.disabled) box.checked = false;
    });
    const checked = checkedRefills();
    refillOptions.forEach((option) => {
      const bundle = option.dataset.refill;
      const isChecked = checked.some((line) => line.bundle === bundle);
      option.classList.toggle('is-selected', isChecked);
      const now = option.querySelector('[data-refill-now]');
      const soldOut = !cart.stock.paper(bundle);
      option.classList.toggle('is-out', soldOut);
      if (now) now.textContent = soldOut ? 'Out of stock' : fmt(paperCents([{ bundle, quantity: isChecked ? refillQty[bundle] : 1 }]));
      const stepper = option.querySelector('[data-refill-stepper]');
      stepper?.classList.toggle('hidden', !isChecked);
      stepper?.classList.toggle('flex', isChecked);
      const qty = option.querySelector('[data-refill-qty]');
      if (qty) qty.textContent = String(refillQty[bundle]);
      const minus = option.querySelector('[data-refill-minus]');
      const plus = option.querySelector('[data-refill-plus]');
      if (minus) minus.disabled = refillQty[bundle] <= 1;
      if (plus) plus.disabled = refillQty[bundle] >= CATALOG.maxPaperPerBundle;
    });
    const packs = checked.reduce((sum, line) => sum + line.quantity, 0);
    if (refillsCount) {
      refillsCount.textContent = packs ? `· ${packs} added` : '';
      refillsCount.classList.toggle('hidden', !packs);
    }
    renderCta();
  }

  refillOptions.forEach((option) => {
    const bundle = option.dataset.refill;
    const step = (delta) => {
      refillQty[bundle] = Math.max(1, Math.min(CATALOG.maxPaperPerBundle, refillQty[bundle] + delta));
      renderRefills();
    };
    option.querySelector('[data-refill-minus]')?.addEventListener('click', () => step(-1));
    option.querySelector('[data-refill-plus]')?.addEventListener('click', () => step(1));
  });

  refillBoxes.forEach((box) => box.addEventListener('change', renderRefills));
  cart.onChange(renderRefills);

  // The paper panel starts open. Desktop keeps it open; phones can collapse it.
  const desktop = window.matchMedia('(min-width: 1024px)');
  function syncRefillsPanel() {
    if (refillsPanel && desktop.matches) refillsPanel.open = true;
  }
  desktop.addEventListener?.('change', syncRefillsPanel);
  syncRefillsPanel();
  refillsPanel?.querySelector('summary')?.addEventListener('click', (event) => {
    if (desktop.matches) event.preventDefault();
  });

  // "Paper Refills" links (nav, cart) open the paper panel on phones.
  function openRefillsFromHash() {
    if (refillsPanel && window.location.hash === '#paper') refillsPanel.open = true;
  }
  document.querySelectorAll('a[href="#paper"], a[href="/#paper"]').forEach((link) => {
    link.addEventListener('click', () => { if (refillsPanel) refillsPanel.open = true; });
  });
  window.addEventListener('hashchange', openRefillsFromHash);
  openRefillsFromHash();

  // ===================== MEMORY BOOKS =====================
  // At most one option (Memory Book or Memory Book Duo), unselected by default. Pressing the
  // selected option again clears it. Like paper, the quantity is per order: it is not multiplied
  // by the number of printer sets. The choice stays when the set, colors, or quantity change.
  let selectedBook = null;
  const bookQty = {};
  bookOptions.forEach((option) => { bookQty[option.dataset.book] = 1; });

  // Chosen books as [{ variant, quantity }].
  function checkedBooks() {
    return selectedBook ? [{ variant: selectedBook, quantity: bookQty[selectedBook] }] : [];
  }

  function bookCents(lines) {
    return lines.reduce((sum, line) => sum + CATALOG.books[line.variant].priceCents * line.quantity, 0);
  }

  function renderBooks() {
    if (selectedBook && !cart.stock.book(selectedBook)) selectedBook = null;
    bookOptions.forEach((option) => {
      const variant = option.dataset.book;
      const isSelected = variant === selectedBook;
      option.classList.toggle('is-selected', isSelected);
      const soldOut = !cart.stock.book(variant);
      option.classList.toggle('is-out', soldOut);
      const toggle = option.querySelector('[data-book-toggle]');
      toggle?.setAttribute('aria-pressed', String(isSelected));
      if (toggle) toggle.disabled = soldOut;
      const now = option.querySelector('[data-book-now]');
      if (now) now.textContent = soldOut ? 'Out of stock' : fmt(bookCents([{ variant, quantity: isSelected ? bookQty[variant] : 1 }]));
      const stepper = option.querySelector('[data-book-stepper]');
      stepper?.classList.toggle('hidden', !isSelected);
      stepper?.classList.toggle('flex', isSelected);
      const qty = option.querySelector('[data-book-qty]');
      if (qty) qty.textContent = String(bookQty[variant]);
      const minus = option.querySelector('[data-book-minus]');
      const plus = option.querySelector('[data-book-plus]');
      if (minus) minus.disabled = bookQty[variant] <= 1;
      if (plus) plus.disabled = bookQty[variant] >= CATALOG.maxBooksPerVariant;
    });
    // Physical notebooks: a Memory Book Duo is two books.
    const books = checkedBooks().reduce((sum, line) => sum + CATALOG.books[line.variant].books * line.quantity, 0);
    if (booksCount) {
      booksCount.textContent = books ? `· ${books} ${books === 1 ? 'book' : 'books'} added` : '';
      booksCount.classList.toggle('hidden', !books);
    }
    renderCta();
  }

  bookOptions.forEach((option) => {
    const variant = option.dataset.book;
    option.querySelector('[data-book-toggle]')?.addEventListener('click', () => {
      const clearing = selectedBook === variant;
      selectedBook = clearing ? null : variant;
      bookQty[variant] = 1;
      trackEvent(clearing ? 'memory_book_cleared' : 'memory_book_selected', { variant, location: 'order_form' });
      renderBooks();
    });
    const step = (delta) => {
      bookQty[variant] = Math.max(1, Math.min(CATALOG.maxBooksPerVariant, bookQty[variant] + delta));
      renderBooks();
    };
    option.querySelector('[data-book-minus]')?.addEventListener('click', () => step(-1));
    option.querySelector('[data-book-plus]')?.addEventListener('click', () => step(1));
  });

  // "Starting at $4.99" in the Memory Book story.
  const lowestBookCents = Math.min(...Object.values(CATALOG.books).map((book) => book.priceCents));
  document.querySelectorAll('[data-book-from]').forEach((el) => { el.textContent = fmt(lowestBookCents); });

  // ===================== HOLIDAY BUNDLE =====================
  // An optional upgrade to the duo, off by default. The accessories inside it are marked
  // "included" below; anything selected there while the upgrade is on is a paid extra.
  const bundleCard = $('bundle-upgrade');
  const bundleBox = $('bundle-checkbox');
  const bundleStatus = $('bundle-status');
  const bundlePromo = $('bundle-promo');
  const accessoriesNote = $('accessories-restored');
  const holiday = CATALOG.products.holiday || null;
  // Accessories picked before the upgrade was turned on, brought back when it is turned off.
  let savedAccessories = null;

  function includedValueCents() {
    if (!holiday) return 0;
    const { paper, books } = holiday.includes;
    return Object.entries(paper).reduce((sum, [bundle, n]) => sum + CATALOG.paper[bundle].priceCents * n, 0) +
      Object.entries(books).reduce((sum, [variant, n]) => sum + CATALOG.books[variant].priceCents * n, 0);
  }

  function accessoryNames(paper, books) {
    return [
      ...paper.map(({ bundle, quantity: n }) => `${n} × ${CATALOG.paper[bundle].name}`),
      ...books.map(({ variant, quantity: n }) => `${n} × ${CATALOG.books[variant].name}`),
    ].join(', ');
  }

  function showAccessoriesNote(text) {
    if (!accessoriesNote) return;
    accessoriesNote.textContent = text;
    accessoriesNote.classList.toggle('hidden', !text);
  }

  function clearAccessories() {
    refillBoxes.forEach((box) => { box.checked = false; });
    Object.keys(refillQty).forEach((bundle) => { refillQty[bundle] = 1; });
    selectedBook = null;
    Object.keys(bookQty).forEach((variant) => { bookQty[variant] = 1; });
  }

  function setBundle(on, location) {
    if (!holiday || on === bundleOn) return;
    bundleOn = on;
    if (on) {
      const paper = checkedRefills();
      const books = checkedBooks();
      savedAccessories = paper.length || books.length ? { paper, books } : null;
      if (savedAccessories) {
        clearAccessories();
        showAccessoriesNote('Your bundle includes paper and Memory Books, so we cleared your other picks. Select any you still want as extras.');
      } else {
        showAccessoriesNote('');
      }
    } else {
      // Extras picked during the upgrade stay. Earlier picks return only where there is no newer one.
      const restored = { paper: [], books: [] };
      const kept = checkedRefills().map((line) => line.bundle);
      (savedAccessories?.paper || []).filter((line) => !kept.includes(line.bundle)).forEach((line) => {
        const box = Array.from(refillBoxes).find((input) => input.value === line.bundle);
        if (!box) return;
        box.checked = true;
        refillQty[line.bundle] = line.quantity;
        restored.paper.push(line);
      });
      const [book] = savedAccessories?.books || [];
      if (book && !selectedBook) {
        selectedBook = book.variant;
        bookQty[book.variant] = book.quantity;
        restored.books.push(book);
      }
      savedAccessories = null;
      const names = accessoryNames(restored.paper, restored.books);
      showAccessoriesNote(names ? `We added your earlier picks back to your total: ${names}.` : '');
    }
    trackEvent(on ? 'holiday_bundle_selected' : 'holiday_bundle_removed', { location });
    renderProduct();
    renderRefills();
    renderBooks();
    renderBundle();
  }

  // "1 included" labels on the accessories inside the bundle, for every set in the form.
  function renderIncluded() {
    document.querySelectorAll('[data-included]').forEach((label) => {
      const [group, key] = label.dataset.included.split(':');
      const each = bundleOn ? holiday.includes[group][key] || 0 : 0;
      label.textContent = each ? `${each * quantity} included · select to add extra` : '';
      label.classList.toggle('hidden', !each);
    });
  }

  function renderBundle() {
    if (!bundleCard) return;
    const offered = Boolean(holiday) && selectedProduct === 'duo';
    bundleCard.classList.toggle('hidden', !offered);
    renderIncluded();
    if (!offered) return;
    // The color pickers already leave out printers that have run out.
    const problem = !cart.stock.bundle() || !hasCompleteColorSelection();
    if (problem && bundleOn) {
      setBundle(false, 'out_of_stock'); // Renders again with the upgrade off.
      return;
    }
    bundleBox.checked = bundleOn;
    bundleBox.disabled = problem;
    bundleCard.classList.toggle('is-selected', bundleOn);
    bundleCard.classList.toggle('is-unavailable', problem);
    bundleStatus.textContent = problem ? 'The Holiday Bundle is out of stock right now, but you can still order printers on their own.' : '';
    bundleStatus.classList.toggle('hidden', !problem);
    const code = cart.promo();
    bundlePromo.classList.toggle('hidden', !code || problem);
    if (code) {
      const discounted = holiday.priceCents - Math.round(holiday.priceCents * CATALOG.promo.percentOff / 100);
      bundlePromo.textContent = bundleOn
        ? `${code} is ready: ${fmt(discounted)} per bundle in your cart.`
        : `${code} only works with this upgrade. Add it to pay ${fmt(discounted)} for everything.`;
    }
  }

  if (holiday && bundleCard) {
    // On desktop the card sits under the photos, where it has room. On phones that spot comes
    // after the add-to-cart button, so the same card goes right under the colors instead.
    const wide = window.matchMedia('(min-width: 1024px)');
    const placeCard = () => {
      const slot = $(wide.matches ? 'bundle-slot-gallery' : 'bundle-slot-form');
      if (bundleCard.parentElement === slot) return;
      const hadFocus = document.activeElement === bundleBox;
      slot.appendChild(bundleCard);
      if (hadFocus) bundleBox.focus({ preventScroll: true });
    };
    wide.addEventListener?.('change', placeCard);
    placeCard();

    // The card's prices come from the catalog.
    const value = includedValueCents();
    const upgrade = holiday.priceCents - CATALOG.products.duo.priceCents;
    const prices = {
      upgrade: `+${fmt(upgrade)}`,
      value: fmt(value),
      save: fmt(value - upgrade),
      classic: fmt(CATALOG.paper.classic.priceCents),
      dreamy: fmt(CATALOG.paper.dreamy.priceCents),
      books: fmt(CATALOG.books.duo.priceCents),
    };
    bundleCard.querySelectorAll('[data-bundle-price]').forEach((el) => { el.textContent = prices[el.dataset.bundlePrice]; });

    bundleBox.addEventListener('change', () => setBundle(bundleBox.checked, 'order_form'));
    cart.onChange(renderBundle);

    // Campaign links: /?bundle=holiday&promo=HOLIDAY10#reserve. These only make a visible,
    // changeable choice; the server and Stripe set the price and the discount.
    const params = new URLSearchParams(window.location.search);
    if (params.get('promo')?.toUpperCase() === CATALOG.promo.code) {
      // Use the link's code once, so removing it and reloading does not bring it back.
      cart.setPromo(CATALOG.promo.code);
      params.delete('promo');
      const query = params.toString();
      history.replaceState(null, '', window.location.pathname + (query ? `?${query}` : '') + window.location.hash);
    }
    if (params.get('bundle') === 'holiday') setBundle(selectedProduct === 'duo', 'campaign_link');
  }

  // ===================== ADD TO CART =====================
  // Printer sets × quantity, plus the per-order paper packs and Memory Books.
  function orderTotalCents() {
    return CATALOG.products[purchaseKey()].priceCents * quantity + paperCents(checkedRefills()) + bookCents(checkedBooks());
  }

  function renderCta() {
    const label = hasCompleteColorSelection()
      ? `${COPY[purchaseKey()].cta} · ${fmt(orderTotalCents())}`
      : `${CATALOG.products[selectedProduct].name} out of stock`;
    ctaLabels.forEach((el) => { el.textContent = label; });
    if (preorderBtn) preorderBtn.disabled = !hasCompleteColorSelection();
    const hasAccessories = checkedRefills().length > 0 || checkedBooks().length > 0;
    paperOnlyBtn?.classList.toggle('hidden', !hasAccessories || bundleOn);
    perOrderNote?.classList.toggle('hidden', !(hasAccessories && quantity > 1));
  }

  function resetAfterAdd() {
    setQuantity(1);
    clearAccessories();
    // The cart has what was chosen; start over with the plain set and nothing to bring back.
    savedAccessories = null;
    setBundle(false, 'added_to_cart');
    showAccessoriesNote('');
    renderRefills();
    renderBooks();
  }

  // Repeated clicks while the cart opens add nothing twice.
  let adding = false;
  function addOnce(fn) {
    if (adding) return;
    adding = true;
    try {
      if (fn()) resetAfterAdd();
    } finally {
      setTimeout(() => { adding = false; }, 400);
    }
  }

  preorderBtn?.addEventListener('click', () => {
    if (!hasCompleteColorSelection()) return;
    addOnce(() => cart.addSet({
      printer: {
        type: 'printer',
        product: purchaseKey(),
        colors: selectedColors.slice(0, requiredColorCount()),
        quantity,
      },
      paper: checkedRefills(),
      books: checkedBooks(),
    }));
  });

  paperOnlyBtn?.addEventListener('click', () => {
    const paper = checkedRefills();
    const books = checkedBooks();
    if (!paper.length && !books.length) return;
    addOnce(() => cart.addSet({ paper, books }));
  });

  // ===================== SEARCH PRICES =====================
  // Keep the page's product data for search engines on the live prices after the sale ends.
  function updateStructuredData() {
    if (CATALOG.saleEndsLabel) return;
    document.querySelectorAll('script[type="application/ld+json"]').forEach((script) => {
      try {
        const data = JSON.parse(script.textContent);
        const product = (data['@graph'] || []).find((node) => node['@type'] === 'Product');
        if (!product) return;
        const [single, duo] = product.offers;
        single.price = (CATALOG.products.single.priceCents / 100).toFixed(2);
        duo.price = (CATALOG.products.duo.priceCents / 100).toFixed(2);
        delete single.priceValidUntil;
        delete duo.priceValidUntil;
        script.textContent = JSON.stringify(data);
      } catch (err) {
        // Leave the markup as it is.
      }
    });
  }

  // ===================== CTA TRACKING =====================
  // data-track names the event; data-track-location (optional) says which button sent it.
  document.querySelectorAll('[data-track]').forEach((el) => {
    el.addEventListener('click', () => {
      trackEvent(el.dataset.track, el.dataset.trackLocation ? { location: el.dataset.trackLocation } : {});
    });
  });

  cart.onChange(() => {
    renderColors();
    renderBooks();
  });
  renderProduct();
  renderRefills();
  renderBooks();
  renderBundle();
  updateStructuredData();
})();
