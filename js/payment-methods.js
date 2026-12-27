// Payment method tiles, and each client's usual method.
'use strict';

// ───────────── each client's usual payment method ─────────────
// The sheet decides: every sync brings { client name: method of their latest payment } from the
// Payments sheet, so both phones agree. A payment saved here updates the list straight away,
// so the next visit already knows it before the next sync.
const methodKey = (name) => String(name || '').trim().replace(/\s+/g, ' ').toLowerCase(); // same as clientKey_ in API.gs
function rememberMethod(name, method) {
  if (!methodKey(name) || !method || !data.ref) return;
  data.ref.lastMethods = data.ref.lastMethods || {};
  data.ref.lastMethods[methodKey(name)] = method;
  persist();
}
function usualMethod(visit) {
  const ms = (data.ref && data.ref.methods) || [];
  // this visit's own last payment first, then what the client paid with last time
  const own = visit.payments && visit.payments.length ? visit.payments[visit.payments.length - 1].method : null;
  const last = ((data.ref && data.ref.lastMethods) || {})[methodKey(visit.name)];
  const m = own || last;
  return m && ms.includes(m) ? m : null;
}

// ───────────── payment method tiles (icon above the name, 3 per row) ─────────────
const MI = (d) => '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
const METHOD_ICONS = {
  cash: MI('<rect x="2.5" y="6" width="19" height="12" rx="2"/><circle cx="12" cy="12" r="2.6"/><path d="M6 9.5v.01M18 14.5v.01"/>'),
  paybox: MI('<path d="M19 7V5.5A1.5 1.5 0 0 0 17.5 4h-12A2.5 2.5 0 0 0 3 6.5v11A2.5 2.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V15"/><path d="M3 6.5A2.5 2.5 0 0 0 5.5 9H20v6h-4a3 3 0 0 1 0-6"/>'),
  bit: MI('<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M11 18.5h2"/>'),
  gift: MI('<rect x="3.5" y="8.5" width="17" height="4" rx="1"/><path d="M5 12.5V20h14v-7.5M12 8.5V20"/><path d="M12 8.5C10.5 4 6.5 4.5 7.5 7c.5 1.2 2.5 1.5 4.5 1.5zM12 8.5c1.5-4.5 5.5-4 4.5-1.5-.5 1.2-2.5 1.5-4.5 1.5z"/>'),
  bank: MI('<path d="M3 9.5 12 4l9 5.5"/><path d="M5 10v7M9.5 10v7M14.5 10v7M19 10v7"/><path d="M3 20h18"/>'),
  card: MI('<rect x="2.5" y="5.5" width="19" height="13" rx="2"/><path d="M2.5 10h19M6 15h4"/>'),
  other: MI('<circle cx="12" cy="12" r="8.5"/><path d="M14.8 9.5c-.5-1-1.6-1.5-2.8-1.5-1.7 0-2.8.9-2.8 2s1 1.7 2.8 2 2.8.9 2.8 2-1.1 2-2.8 2c-1.2 0-2.3-.5-2.8-1.5M12 6.5V8M12 16v1.5"/>')
};
function methodIcon(m) {
  const k = String(m).toLowerCase();
  if (k.includes('cash')) return METHOD_ICONS.cash;
  if (k.includes('paybox')) return METHOD_ICONS.paybox;
  if (k.includes('gift')) return METHOD_ICONS.gift;
  if (k.includes('bit')) return METHOD_ICONS.bit;
  if (k.includes('bank') || k.includes('transfer')) return METHOD_ICONS.bank;
  if (k.includes('card') || k.includes('credit')) return METHOD_ICONS.card;
  return METHOD_ICONS.other;
}
function methodTiles(id, selected) {
  return '<div class="mgrid" id="' + id + '" role="radiogroup">' +
    data.ref.methods.map((m) => '<button type="button" role="radio" aria-checked="' + (m === selected) + '" class="mtile' + (m === selected ? ' on' : '') + '" data-v="' + esc(m) + '">' +
      methodIcon(m) + '<span>' + esc(m) + '</span></button>').join('') + '</div>';
}
function wireTiles(root, id, onPick) {
  const tiles = root.querySelectorAll('#' + id + ' .mtile');
  tiles.forEach((c) => {
    c.onclick = () => {
      tiles.forEach((x) => { x.classList.toggle('on', x === c); x.setAttribute('aria-checked', x === c); });
      onPick(c.dataset.v);
    };
  });
}
