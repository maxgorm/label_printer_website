/**
 * Sentimo analytics and advertising measurement: consent + Google Analytics +
 * Meta Pixel + attribution capture.
 *
 * - Nothing analytics- or advertising-related loads or is stored until consent is granted.
 *   Pages define only a gtag() stub that queues to window.dataLayer; gtag.js itself is
 *   loaded here, after consent, so Google receives nothing before then.
 *   Opt-in regions (EEA, UK, CH) and unknown locations see a banner. Elsewhere,
 *   measurement is on unless the visitor opts out (or sends Global Privacy Control).
 *   Visitors can change their choice any time from the Privacy Policy page.
 * - Set META_PIXEL_ID below (same value as the server's META_PIXEL_ID env var).
 *   While it is empty this script does nothing.
 * - A page can load this script with data-no-pixel to use Google Analytics only
 *   (the consent choice still covers both).
 */
(function () {
  'use strict';

  var META_PIXEL_ID = '1316836297198762';
  var GA_ID = 'G-XF7KSGXZVW';
  var OPENAI_PIXEL_ID = 'PiJ397LzGEEWAM2CUF2z2p';
  var script = document.currentScript;
  var NO_PIXEL = !!(script && script.hasAttribute('data-no-pixel'));
  if (NO_PIXEL) { META_PIXEL_ID = ''; OPENAI_PIXEL_ID = ''; }

  var CONSENT_KEY = 'sentimo_consent_v2';
  var ATTR_KEY = 'sentimo_attr';
  var XID_KEY = 'sentimo_xid';
  var OPT_IN_COUNTRIES = ('AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE ' +
    'IS LI NO GB CH').split(' ');

  var consent = 'pending'; // 'pending' | 'granted' | 'denied'
  var queue = [];
  var pixelLoaded = false;
  var gaLoaded = false;
  var openaiLoaded = false;
  var visitorId = '';

  function store(key, value) {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch (e) { /* storage unavailable */ }
  }
  function read(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }

  function newEventId(prefix) {
    var rand = (window.crypto && crypto.randomUUID) ? crypto.randomUUID()
      : String(Date.now()) + Math.random().toString(16).slice(2);
    return (prefix || 'evt') + '_' + rand;
  }

  function cookie(name) {
    var match = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    return match ? decodeURIComponent(match[1]) : '';
  }

  // ---------- Google Analytics ----------
  function gtag() {
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push(arguments);
  }
  function loadAnalytics() {
    if (!GA_ID) return;
    window['ga-disable-' + GA_ID] = false;
    if (gaLoaded) {
      gtag('consent', 'update', { analytics_storage: 'granted' });
      return;
    }
    gaLoaded = true;
    // The page's stub has already queued gtag('js') and gtag('config'); gtag.js
    // processes that queue (and any events queued since) once it loads.
    var s = document.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtag/js?id=' + GA_ID;
    document.head.appendChild(s);
  }
  function stopAnalytics() {
    if (!GA_ID) return;
    window['ga-disable-' + GA_ID] = true;
    if (gaLoaded) gtag('consent', 'update', { analytics_storage: 'denied' });
    // Clear Google Analytics' first-party cookies on this domain and its parent.
    var host = window.location.hostname.replace(/^www\./, '');
    document.cookie.split('; ').forEach(function (pair) {
      var name = pair.split('=')[0];
      if (name === '_ga' || name.indexOf('_ga_') === 0) {
        document.cookie = name + '=; Max-Age=0; path=/';
        document.cookie = name + '=; Max-Age=0; path=/; domain=.' + host;
      }
    });
  }

  // ---------- Meta External ID ----------
  // A random ID for this browser, sent to Meta by both the Pixel and the server so their
  // events match. 64 hex characters, the shape of a SHA-256 hash, so it is passed on as is.
  function externalId() {
    if (visitorId) return visitorId;
    var saved = read(XID_KEY) || '';
    if (/^[0-9a-f]{64}$/.test(saved)) visitorId = saved;
    else if (window.crypto && crypto.getRandomValues) {
      visitorId = Array.prototype.map.call(crypto.getRandomValues(new Uint8Array(32)), function (byte) {
        return (byte < 16 ? '0' : '') + byte.toString(16);
      }).join('');
      store(XID_KEY, visitorId);
    }
    return visitorId;
  }

  // ---------- Meta Pixel ----------
  function loadPixel() {
    if (!META_PIXEL_ID || pixelLoaded) return;
    pixelLoaded = true;
    /* eslint-disable */
    !function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
    n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;
    n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;
    t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,
    document,'script','https://connect.facebook.net/en_US/fbevents.js');
    /* eslint-enable */
    // No automatic button-click / microdata events: only the events defined here.
    window.fbq('set', 'autoConfig', false, META_PIXEL_ID);
    var id = externalId();
    window.fbq('init', META_PIXEL_ID, id ? { external_id: id } : {});
  }

  function send(name, data, eventId) {
    var options = eventId ? { eventID: eventId } : undefined;
    if (options) window.fbq('track', name, data || {}, options);
    else window.fbq('track', name, data || {});
  }

  function track(name, data, eventId) {
    if (!META_PIXEL_ID) return false;
    if (consent === 'pending') {
      queue.push([name, data, eventId]);
      return false;
    }
    if (consent !== 'granted') return false;
    loadPixel();
    send(name, data, eventId);
    return true;
  }

  // OpenAI's pixel captures the ad click reference on landing pages.
  function loadOpenAI() {
    if (!OPENAI_PIXEL_ID) return;
    if (openaiLoaded) { window.oaiq('consent', true); return; }
    openaiLoaded = true;
    (function (w, d) {
      if (w.oaiq) return;
      var q = function () { q.q.push(arguments); };
      q.q = [];
      w.oaiq = q;
      var s = d.createElement('script');
      s.async = true;
      s.src = 'https://bzrcdn.openai.com/sdk/oaiq.min.js';
      d.head.appendChild(s);
    })(window, document);
    window.oaiq('consent', true);
    window.oaiq('init', { pixelId: OPENAI_PIXEL_ID });
  }

  function openaiPurchase(p, eventId) {
    if (consent !== 'granted' || !OPENAI_PIXEL_ID) return false;
    loadOpenAI();
    window.oaiq('measure', 'order_created', {
      type: 'contents', amount: Math.round(p.value * 100), currency: p.currency,
      contents: (p.contents || []).map(function (item) {
        return { id: item.id, content_type: 'product', quantity: item.quantity };
      })
    }, { event_id: eventId });
    return true;
  }

  // ---------- attribution (first-party, only with consent) ----------
  function captureAttribution() {
    var params = new URLSearchParams(window.location.search);
    var keys = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];
    var hasNew = false;
    var saved = {};
    try { saved = JSON.parse(read(ATTR_KEY) || '{}'); } catch (e) { saved = {}; }
    keys.forEach(function (key) {
      if (params.get(key)) { saved[key] = params.get(key); hasNew = true; }
    });
    if (params.get('ref')) { saved.ref = params.get('ref'); hasNew = true; }
    if (params.get('fbclid')) {
      saved.fbclid = params.get('fbclid');
      saved.fbclid_ts = Date.now();
      hasNew = true;
    }
    if (hasNew || !saved.landing) {
      if (hasNew) saved.landing = window.location.pathname;
      saved.landing = saved.landing || window.location.pathname;
      store(ATTR_KEY, JSON.stringify(saved));
    }
  }

  function attribution() {
    if (consent !== 'granted') return { consent: false };
    var saved = {};
    try { saved = JSON.parse(read(ATTR_KEY) || '{}'); } catch (e) { saved = {}; }
    var fbc = cookie('_fbc');
    if (!fbc && saved.fbclid) fbc = 'fb.1.' + saved.fbclid_ts + '.' + saved.fbclid;
    return {
      consent: true,
      fbp: cookie('_fbp') || undefined,
      fbc: fbc || undefined,
      external_id: externalId() || undefined,
      // The OpenAI SDK captures this on the landing page after measurement consent.
      // Attach it to the checkout so a paid order can be investigated later.
      openai_oppref: new URLSearchParams(window.location.search).get('oppref') || cookie('__oppref') || undefined,
      utm_source: saved.utm_source, utm_medium: saved.utm_medium, utm_campaign: saved.utm_campaign,
      utm_content: saved.utm_content, utm_term: saved.utm_term,
      ref: saved.ref,
      landing: saved.landing,
      src: window.location.origin + window.location.pathname
    };
  }

  // ---------- consent ----------
  function grant() {
    consent = 'granted';
    loadAnalytics();
    captureAttribution();
    loadPixel();
    loadOpenAI();
    if (OPENAI_PIXEL_ID) window.oaiq('measure', 'page_viewed', { type: 'contents' });
    if (META_PIXEL_ID) send('PageView', {}, newEventId('pv'));
    var pending = queue; queue = [];
    pending.forEach(function (item) { track(item[0], item[1], item[2]); });
  }
  function deny() {
    consent = 'denied';
    queue = [];
    store(ATTR_KEY, null);
    store(XID_KEY, null);
    visitorId = '';
    stopAnalytics();
    if (openaiLoaded) window.oaiq('consent', false);
    if (pixelLoaded) {
      window.fbq('consent', 'revoke');
      // Stop further sending; clear Meta's first-party cookies on this domain.
      ['_fbp', '_fbc'].forEach(function (name) {
        document.cookie = name + '=; Max-Age=0; path=/';
      });
    }
  }

  function choose(value) {
    store(CONSENT_KEY, value);
    var wasGranted = consent === 'granted';
    if (value === 'granted') { if (!wasGranted) grant(); } else deny();
    removeBanner();
  }

  function removeBanner() {
    var el = document.getElementById('sentimo-consent');
    if (el) el.remove();
  }

  function showBanner(forPreferences) {
    if (document.getElementById('sentimo-consent')) return;
    var bar = document.createElement('div');
    bar.id = 'sentimo-consent';
    bar.setAttribute('role', 'dialog');
    bar.setAttribute('aria-label', 'Analytics and advertising preferences');
    bar.style.cssText = 'position:fixed;left:12px;right:12px;bottom:12px;z-index:2147483000;max-width:560px;' +
      'margin:0 auto;background:#fff;color:#1F2937;border:1px solid #FFE8F0;border-radius:16px;' +
      'box-shadow:0 8px 30px rgba(0,0,0,.18);padding:16px 18px;font:14px/1.45 "DM Sans",system-ui,sans-serif;';
    var text = document.createElement('p');
    text.style.cssText = 'margin:0 0 12px';
    text.textContent = 'We use Google Analytics to understand how our site is used, and Meta and OpenAI advertising ' +
      'measurement to understand which of our ads lead to orders. They share limited site activity with ' +
      'Google, Meta and OpenAI and, after a purchase, order details with Meta and OpenAI. ';
    var link = document.createElement('a');
    link.href = '/privacy.html#advertising';
    link.textContent = 'Learn more';
    link.style.cssText = 'color:#D42A62;text-decoration:underline';
    text.appendChild(link);
    var row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap';
    function button(label, value, primary) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText = 'cursor:pointer;border-radius:999px;padding:8px 18px;font:inherit;font-weight:600;' +
        (primary ? 'background:#F53F7B;color:#fff;border:1px solid #F53F7B' : 'background:#fff;color:#1F2937;border:1px solid #D1D5DB');
      b.addEventListener('click', function () { choose(value); });
      return b;
    }
    row.appendChild(button('Decline', 'denied', false));
    row.appendChild(button('Accept', 'granted', true));
    bar.appendChild(text);
    bar.appendChild(row);
    document.body.appendChild(bar);
    if (forPreferences) row.lastChild.focus();
  }

  function init() {
    if (!META_PIXEL_ID && !GA_ID) return;
    var stored = read(CONSENT_KEY);
    // Preserve existing opt-outs while asking for a fresh choice for the new partner.
    if (!stored && read('sentimo_consent') === 'denied') stored = 'denied';
    if (navigator.globalPrivacyControl === true) { deny(); return; }
    if (stored === 'granted') return grant();
    if (stored === 'denied') { consent = 'denied'; return; }

    fetch('/api/geo', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (data) { return data && data.country; })
      .catch(function () { return null; })
      .then(function (country) {
        if (country && OPT_IN_COUNTRIES.indexOf(country) === -1) {
          grant(); // opt-out region: on by default, changeable on the Privacy page
        } else {
          showBanner(false); // opt-in region or unknown location: wait for a choice
        }
      });
  }

  window.SentimoTrack = {
    track: track,
    openaiPurchase: openaiPurchase,
    newEventId: newEventId,
    attribution: attribution,
    consentState: function () { return consent; },
    openPreferences: function () { showBanner(true); },
    /** Navigate after a short pause so an in-flight pixel request can leave the page. */
    navigate: function (url) {
      if (consent === 'granted' && META_PIXEL_ID) setTimeout(function () { window.location.href = url; }, 200);
      else window.location.href = url;
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
