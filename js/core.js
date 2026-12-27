// Shared basics: settings of the app, page elements, storage, the Google API call, formatting, cost calculation, pop-ups.
'use strict';

const API_URL = (window.APP_CONFIG || {}).API_URL;
const KEY_STORAGE = 'bbl.key';
const DATA_STORAGE = 'bbl.data.v2';
const STALE_MS = 2 * 60 * 1000; // background check for other people's changes: on open, on ↻, and when data is older than this
const AUTO_SYNC_MS = 2 * 60 * 1000; // ...and every 2 minutes while the app is open (catches edits typed straight into the sheet)
const CHANGE_CHECK_MS = 10 * 1000; // every 10 s: "did the other phone save anything?" — a full sync only if it did
const UNPAID_FROM_ROW = 1856; // keep in sync with Code.gs
const RECEIPTS_FROM_ROW = 1770; // the receipts script's START_ROW

const $view = document.getElementById('view');
const $modalRoot = document.getElementById('modalRoot');
const $toast = document.getElementById('toast');
const $refresh = document.getElementById('refreshBtn');
// the visit sheet: slides up over Today / Unpaid, the list stays visible above it
const $sheetLayer = document.createElement('div');
$sheetLayer.className = 'sheet-layer';
$sheetLayer.innerHTML =
  '<div class="sheet-catch" aria-hidden="true"></div>' +
  '<div class="visit-sheet" role="dialog" aria-modal="true" aria-label="Visit">' +
  '<div class="sheet-grab" aria-hidden="true"><span></span></div>' +
  '<div class="sheet-head"></div><div class="sheet-body"></div><div class="sheet-foot"></div></div>';
document.body.appendChild($sheetLayer);
const $sheet = $sheetLayer.querySelector('.visit-sheet');
const $sheetHead = $sheetLayer.querySelector('.sheet-head');
const $sheetBody = $sheetLayer.querySelector('.sheet-body');
const $sheetFoot = $sheetLayer.querySelector('.sheet-foot');
const $sheetCatch = $sheetLayer.querySelector('.sheet-catch');

// ───────────── storage (wrapped: storage can fail in private mode) ─────────────
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* ignore */ } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } }
};

// data = { ref, today, unpaid, syncedAt }
let data = store.get(DATA_STORAGE);
const state = { route: null, form: null };
const persist = () => store.set(DATA_STORAGE, data);

// ───────────── API ─────────────
async function api(action, payload) {
  if (!API_URL || API_URL.indexOf('PASTE_') === 0) throw new Error('The API address is missing in config.js');
  const body = Object.assign({ key: store.get(KEY_STORAGE), action }, payload || {});
  let res;
  try {
    // text/plain avoids a CORS pre-flight request, which Apps Script does not support
    res = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body) });
  } catch (e) {
    throw new Error('No connection. Check the internet and try again.');
  }
  let json;
  try { json = await res.json(); } catch (e) { throw new Error('Unexpected answer from Google (' + res.status + ')'); }
  if (!json.ok) {
    if (json.error === 'UNAUTHORIZED') { logout(); throw new Error('Access key not accepted'); }
    throw new Error(json.error || 'Something went wrong');
  }
  api.lastChange = typeof json.change === 'number' ? json.change : null; // set by saves
  return json.data;
}

// ───────────── formatting ─────────────
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => {
  const v = Number(n) || 0;
  const s = Math.abs(v) % 1 ? Math.abs(v).toFixed(2) : String(Math.abs(v));
  return (v < 0 ? '−' : '') + '₪' + s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
};
const dmy = (iso) => iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4) : '';
const monthName = (iso) => new Date(iso + 'T12:00:00').toLocaleString('en-GB', { month: 'long' });
const initials = (name) => {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  return ((parts[0] || '')[0] || '') + ((parts[1] || '')[0] || '');
};
const statusClass = (s) => s === 'Paid' ? 'paid' : s === 'Partial' ? 'partial' : 'unpaid';
const localToday = () => {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
};
const tempId = (prefix) => prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

function toast(msg, isError) {
  $toast.textContent = msg;
  $toast.className = 'toast show' + (isError ? ' error' : '');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { $toast.className = 'toast' + (isError ? ' error' : ''); }, isError ? 4500 : 1800);
}

// ───────────── calculations (same formulas as AppSheet / Code.gs) ─────────────
// A service priced ₪0 in Prices (Design, Tip, Cancellation…) has its amount typed per visit.
// Products is ₪0 too, but it's priced by the products chosen.
function isAmountService(s) {
  const p = data.ref.prices.find((x) => x.service === s);
  return !!p && s !== 'Products' && Number(p.price) === 0;
}

function calcCost(v) {
  const priceOf = {};
  data.ref.prices.forEach((p) => { priceOf[p.service] = p.price; });
  let total = 0;
  const amounts = v.amounts || {};
  v.services.forEach((s) => {
    if (s === 'Fix' || priceOf[s] === undefined) return;
    total += isAmountService(s) ? Number(amounts[s]) || 0 : priceOf[s];
  });
  if (v.services.includes('Fix')) total += (Number(v.fixes) || 0) * (priceOf.Fix || 0);
  if (v.services.length) total -= Number(v.discount) || 0;
  if (v.services.includes('Products')) {
    const pp = {};
    data.ref.products.forEach((p) => { pp[p.name] = p.price; });
    v.products.forEach((n) => { total += pp[n] || 0; });
  }
  return total;
}

/**
 * Recomputes totals / status of a visit (in place). The cost itself is only
 * recalculated when the visit is saved (recalcCost), like AppSheet — so an old
 * visit keeps its stored cost even if prices changed since.
 */
function finishVisit(v, recalcCost) {
  if (recalcCost) {
    v.costBlank = v.services.length === 0;
    v.cost = v.costBlank ? 0 : calcCost(v);
  }
  v.totalPaid = v.payments.reduce((t, p) => t + (Number(p.amount) || 0), 0);
  v.balance = v.cost - v.totalPaid;
  v.status = (!v.costBlank && v.totalPaid > 0 && v.balance <= 0) ? 'Paid'
    : v.totalPaid > 0 ? 'Partial' : (v.paid ? 'Paid' : 'Unpaid');
  return v;
}

// ───────────── modal helpers ─────────────
function openSheet(html, onMount) {
  const wrap = document.createElement('div');
  wrap.className = 'backdrop';
  wrap.innerHTML = '<div class="sheet" role="dialog" aria-modal="true">' + html + '</div>';
  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  $modalRoot.appendChild(wrap);
  function close() { wrap.remove(); }
  if (onMount) onMount(wrap.querySelector('.sheet'), close);
  return close;
}

function confirmSheet(title, text, okLabel, danger) {
  return new Promise((resolve) => {
    openSheet(
      '<h2>' + esc(title) + '</h2><p>' + esc(text) + '</p>' +
      '<div class="stack"><button class="btn ' + (danger ? 'danger' : '') + '" data-ok>' + esc(okLabel) + '</button>' +
      '<button class="btn secondary" data-cancel>Cancel</button></div>',
      (el, close) => {
        el.querySelector('[data-ok]').onclick = () => { close(); resolve(true); };
        el.querySelector('[data-cancel]').onclick = () => { close(); resolve(false); };
      }
    );
  });
}

const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function skeleton(n) {
  let s = '<div class="cards">';
  for (let i = 0; i < n; i++) s += '<div class="skeleton"></div>';
  return s + '</div>';
}
