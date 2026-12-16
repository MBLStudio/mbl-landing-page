/*
 * Where each visit comes from + contact and form events (no dependencies).
 * Load it in every page BEFORE consent.js.
 *
 * 1. Origin. Works out how the visitor arrived (utm_* parameters, ad click ids or the
 *    referring site) and the first page they saw. It travels between our own pages in the link
 *    itself (a #de=... fragment, removed from the address bar on arrival). No cookies, no
 *    localStorage, no sessionStorage. The form sends it with the lead, so every lead has an
 *    origin even when the visitor rejects analytics.
 * 2. Events. Only reach Google Analytics if the visitor accepted it (window.gtag exists):
 *      cta_formulario       click on a link that leads to the form        { page }
 *      contact              click on WhatsApp, phone or email             { method, page }
 *      formulario_empezado  first answer or first field                   { page }
 *      formulario_paso      step reached, sent by goStep()                { page, paso }
 *      formulario_campo     field filled in: its name, NEVER its content  { page, campo }
 *      formulario_error     the lead could not be sent                    { page }
 *      generate_lead        confirmed lead, sent by submitDiag()
 */
(function () {
  'use strict';

  var ENGINES = { google: 'google', bing: 'bing', duckduckgo: 'duckduckgo', yahoo: 'yahoo', ecosia: 'ecosia', qwant: 'qwant' };
  var SOCIAL = [
    [/(^|\.)instagram\.com$/, 'instagram'], [/(^|\.)facebook\.com$/, 'facebook'],
    [/(^|\.)(linkedin\.com|lnkd\.in)$/, 'linkedin'], [/(^|\.)tiktok\.com$/, 'tiktok'],
    [/(^|\.)(youtube\.com|youtu\.be)$/, 'youtube'], [/(^|\.)(t\.co|x\.com|twitter\.com)$/, 'x'],
    [/(^|\.)whatsapp\.com$/, 'whatsapp']
  ];
  var AI = [
    [/(^|\.)(chatgpt\.com|openai\.com)$/, 'chatgpt'], [/(^|\.)perplexity\.ai$/, 'perplexity'],
    [/^gemini\.google\.com$/, 'gemini'], [/(^|\.)claude\.ai$/, 'claude'], [/^copilot\.microsoft\.com$/, 'copilot']
  ];
  var ANDROID = {
    'com.instagram.android': 'instagram', 'com.linkedin.android': 'linkedin',
    'com.facebook.katana': 'facebook', 'com.zhiliaoapp.musically': 'tiktok',
    'com.google.android.gm': 'gmail', 'com.google.android.googlequicksearchbox': 'google'
  };
  // Short names Meta and others put in their own links (utm_source=ig)
  var ALIAS = { ig: 'instagram', fb: 'facebook', li: 'linkedin', tt: 'tiktok', yt: 'youtube' };
  var NAMES = {
    instagram: 'Instagram', facebook: 'Facebook', linkedin: 'LinkedIn', tiktok: 'TikTok',
    youtube: 'YouTube', google: 'Google', bing: 'Bing', chatgpt: 'ChatGPT', whatsapp: 'WhatsApp'
  };

  function tidy(value) {
    return String(value || '').toLowerCase().replace(/[^a-z0-9áéíóúüñ._\/-]+/g, '-').slice(0, 60);
  }

  function isOurs(host) {
    return host === location.hostname || /(^|\.)mblcorporacion\.es$/.test(host);
  }

  function match(list, host) {
    for (var i = 0; i < list.length; i++) if (list[i][0].test(host)) return list[i][1];
    return '';
  }

  // { source, medium, campaign, entry }
  function fromVisit() {
    var q = new URLSearchParams(location.search);
    var entry = tidy(location.pathname);
    function origin(source, medium, campaign) {
      return { source: tidy(source), medium: tidy(medium), campaign: tidy(campaign), entry: entry };
    }
    var utm = q.get('utm_source');
    if (utm) return origin(ALIAS[utm.toLowerCase()] || utm, q.get('utm_medium'), q.get('utm_campaign'));
    if (q.get('gclid') || q.get('gbraid') || q.get('wbraid')) return origin('google', 'cpc', '');

    var ref = null;
    try { ref = document.referrer ? new URL(document.referrer) : null; } catch (e) { /* malformed referrer */ }
    if (!ref) return q.get('fbclid') ? origin('facebook', 'social', '') : origin('directo', '', '');
    var host = ref.hostname.replace(/^www\./, '');
    if (ref.protocol === 'android-app:') {
      var app = ANDROID[host];
      return origin(app || host, app === 'google' ? 'organic' : app === 'gmail' ? 'email' : app ? 'social' : 'referral', '');
    }
    // One of our own pages without the fragment (link opened in a way we could not mark)
    if (isOurs(host)) return origin('sin-dato', '', '');
    var name = match(AI, host);
    if (name) return origin(name, 'ia', '');
    name = match(SOCIAL, host);
    if (name) return origin(name, 'social', '');
    var engine = host.match(/(^|\.)(google|bing|duckduckgo|yahoo|ecosia|qwant)\.[a-z.]+$/);
    if (engine) return origin(ENGINES[engine[2]], 'organic', '');
    return origin(host, 'referral', '');
  }

  // "#de=..." or "#section~de=..."
  function fromFragment() {
    var m = location.hash.match(/^#(?:([\w-]+)~)?de=(.*)$/);
    if (!m) return null;
    var parts;
    try { parts = decodeURIComponent(m[2]).split('|'); } catch (e) { parts = []; }
    var found = { source: tidy(parts[0]) || 'sin-dato', medium: tidy(parts[1]), campaign: tidy(parts[2]), entry: tidy(parts[3]) };
    var state = history.state && typeof history.state === 'object' ? history.state : {};
    state.mblDe = found; // survives reload and "back"
    history.replaceState(state, '', location.pathname + location.search + (m[1] ? '#' + m[1] : ''));
    var section = m[1] && document.getElementById(m[1]);
    if (section) section.scrollIntoView();
    return found;
  }

  var carried = fromFragment() || (history.state && history.state.mblDe) || null;
  var origin = carried || fromVisit();
  var page = location.pathname.replace(/^\/|\/$|index\.html$/g, '') || 'portada';

  function send(name, params) {
    if (!window.gtag) return;
    params = params || {};
    params.page = page;
    window.gtag('event', name, params);
  }

  window.mblMedicion = {
    evento: send,
    // Text for the lead: "instagram / organico / reel-carta · entró por /restaurantes/ · envió desde mblcorporacion.es/diagnostico/"
    texto: function () {
      return [origin.source, origin.medium, origin.campaign].filter(Boolean).join(' / ') +
        (origin.entry ? ' · entró por ' + origin.entry : '') +
        ' · envió desde ' + location.hostname + location.pathname;
    },
    // Same data in fields, for the CRM
    datos: function () {
      return { fuente: origin.source, medio: origin.medium, campana: origin.campaign, entrada: origin.entry };
    },
    nombre: function () { return NAMES[origin.source] || ''; },
    // For consent.js: if analytics is accepted on a later page, GA would see our own site as the
    // referrer and count the visit as direct. On the entry page GA already sees the real origin.
    campana: function () {
      if (!carried || origin.source === 'directo' || origin.source === 'sin-dato') return null;
      var c = { campaign_source: origin.source, campaign_medium: origin.medium || 'referral' };
      if (origin.campaign) c.campaign_name = origin.campaign;
      return c;
    }
  };

  // WhatsApp: the message starts by saying which page (and network) they come from; they can edit it
  document.querySelectorAll('a[href*="wa.me/"]').forEach(function (a) {
    var url = new URL(a.href);
    var from = [];
    if (page !== 'portada') from.push(page.replace(/[-\/]/g, ' '));
    if (window.mblMedicion.nombre()) from.push('vengo de ' + window.mblMedicion.nombre());
    var text = (url.searchParams.get('text') || 'Hola MBL Studio, os escribo desde vuestra web') + (from.length ? ' (' + from.join(', ') + ')' : '');
    a.href = url.origin + url.pathname + '?text=' + encodeURIComponent(text);
  });

  function mark(a) {
    var url;
    try { url = new URL(a.href); } catch (e) { return; }
    if (!/^https?:$/.test(url.protocol) || !isOurs(url.hostname)) return;
    if (url.pathname === location.pathname && url.hostname === location.hostname && url.hash) return; // same-page anchor
    if (url.hash.indexOf('de=') !== -1) return; // already marked
    var data = encodeURIComponent([origin.source, origin.medium, origin.campaign, origin.entry].join('|'));
    a.href = url.origin + url.pathname + url.search + '#' + (url.hash.length > 1 ? url.hash.slice(1) + '~' : '') + 'de=' + data;
  }

  function onLink(e) {
    var a = e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    // Link to the page we are already on (logo on the home page): marking it would only change the
    // fragment and nothing would happen, so go to the top and keep the origin
    var plainClick = e.type === 'click' && !e.ctrlKey && !e.metaKey && !e.shiftKey && a.target !== '_blank';
    if (plainClick && a.href.split('#')[0] === location.origin + location.pathname && a.href.indexOf('#') === -1) {
      e.preventDefault();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    mark(a);
    if (e.type !== 'click') return;
    var href = a.getAttribute('href');
    if (href.indexOf('tel:') === 0) send('contact', { method: 'telefono' });
    else if (href.indexOf('mailto:') === 0) send('contact', { method: 'email' });
    else if (href.indexOf('wa.me/') !== -1) send('contact', { method: 'whatsapp' });
    else if (/\/diagnostico\/|#diagnostico\b/.test(href)) send('cta_formulario');
  }
  document.addEventListener('click', onLink, true);
  document.addEventListener('auxclick', onLink, true); // middle click
  document.addEventListener('contextmenu', onLink, true); // "open in a new tab"

  // Form
  var started = false;
  var seen = {};
  function start() {
    if (started) return;
    started = true;
    send('formulario_empezado');
  }
  document.addEventListener('click', function (e) {
    if (e.target.closest && e.target.closest('.diag-opt')) start();
  }, true); // before the inline handler, so it precedes any step event
  var form = document.getElementById('diag-form');
  if (form) form.addEventListener('change', function (e) {
    var field = e.target.name;
    if (!field || field === 'website' || !e.target.value || seen[field]) return;
    seen[field] = true;
    start();
    send('formulario_campo', { campo: field });
  });
})();
