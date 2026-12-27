/* Beauty by Limor — PWA front end (no build step, plain JavaScript)
 *
 * Speed design: screens NEVER wait for Google.
 *  - All lists live on the phone (memory + localStorage) and render instantly.
 *  - One background "sync" call refreshes everything after changes / when the app opens.
 *  - Saves update the screen immediately and are sent to Google in a background queue,
 *    in order. If a save fails, the app shows an error and reloads the real data.
 */
(function () {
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

  // ───────────── local lists ─────────────
  function findLocal(id) {
    const all = (data.today ? data.today.visits : []).concat(data.unpaid ? data.unpaid.visits : []);
    if (data.unpaid && data.unpaid.noReceipt) all.push(...data.unpaid.noReceipt);
    return all.find((v) => v.id === id) || findLookedUp(id);
  }

  // ───────────── earlier days and client history (looked up when needed, kept in memory) ─────────────
  const CLIENTS_STORAGE = 'bbl.clients.v1';
  const dayVisits = {};     // "yyyy-MM-dd" → that day's visits (never today: that's data.today)
  let daysChange = -1;      // the sheet's change number the days above belong to
  const clientVisits = {};  // client key → { change, visits (newest first) }
  const monthVisits = {};   // "yyyy-MM" → { change, visits }: who is behind each line of the report
  let clientList = store.get(CLIENTS_STORAGE); // { change, list: [[name, visits, last visit, usual service]] }
  const LOOKBACK_DAYS = 14; // days fetched at once, so stepping back is instant
  const shiftDay = (iso, n) => {
    const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  };
  const sheetChange = () => (data && data.change) || 0;
  const clientsStale = () => !clientList || clientList.change < sheetChange();
  const clientInfo = (name) => {
    const c = clientList && methodKey(name) && clientList.list.find((x) => methodKey(x[0]) === methodKey(name));
    return c ? { name: c[0], visits: c[1], last: c[2], usual: c[3] } : null;
  };

  function findLookedUp(id) {
    for (const list of Object.values(dayVisits)) { const v = list.find((x) => x.id === id); if (v) return v; }
    for (const c of Object.values(clientVisits).concat(Object.values(monthVisits))) { const v = c.visits.find((x) => x.id === id); if (v) return v; }
    return null;
  }

  /** A visit was saved (next) or deleted (next = null) here: keep what was looked up right, without asking Google again. */
  function updateLookedUp(ids, prev, next) {
    const keep = (x) => !ids.includes(x.id);
    Object.keys(dayVisits).forEach((d) => { dayVisits[d] = dayVisits[d].filter(keep); });
    Object.values(clientVisits).concat(Object.values(monthVisits)).forEach((c) => { c.visits = c.visits.filter(keep); });
    if (next && next.name) {
      const month = monthVisits[(next.date || '').slice(0, 7)];
      if (month) month.visits.push(next);
      const day = next.date !== localToday() && dayVisits[next.date];
      if (day) { day.push(next); day.sort((a, b) => (a.rowNumber || 1e9) - (b.rowNumber || 1e9)); }
      const c = clientVisits[methodKey(next.name)];
      if (c) { c.visits.push(next); c.visits.sort((a, b) => a.date > b.date ? -1 : a.date < b.date ? 1 : (b.rowNumber || 1e9) - (a.rowNumber || 1e9)); }
    }
    if (!clientList) return;
    const from = prev && methodKey(prev.name), to = next && methodKey(next.name);
    const at = (k) => clientList.list.findIndex((x) => methodKey(x[0]) === k);
    if (from && from !== to) { const i = at(from); if (i >= 0 && --clientList.list[i][1] <= 0) clientList.list.splice(i, 1); }
    if (to && from !== to) {
      const i = at(to);
      if (i < 0) clientList.list.push([next.name.trim().replace(/\s+/g, ' '), 1, next.date, '']);
      else { clientList.list[i][1]++; if (next.date > clientList.list[i][2]) clientList.list[i][2] = next.date; }
    }
    if (from !== to) store.set(CLIENTS_STORAGE, clientList);
  }

  // our own save is already in the lists above, so they are as new as the sheet
  function lookedUpIsCurrent(before, now) {
    if (daysChange === before) daysChange = now;
    if (clientList && clientList.change === before) { clientList.change = now; store.set(CLIENTS_STORAGE, clientList); }
    Object.values(clientVisits).concat(Object.values(monthVisits)).forEach((c) => { if (c.change === before) c.change = now; });
  }

  const saving = () => !!(queue.length || queueRunning);
  const oldScript = (e) => /Unknown action/.test(e.message) ? 'Update the Google script (Code.gs) first: this needs the new version.' : e.message;
  const lookupBusy = {};
  /** Fetches the two weeks up to `to` in the background (and the list of clients, when it is out of date). */
  async function loadDays(to) {
    if (lookupBusy[to]) return;
    lookupBusy[to] = true;
    const gen = editGen;
    let error = null, again = false;
    try {
      const from = shiftDay(to, 1 - LOOKBACK_DAYS);
      const r = await api('days', { from, to, clients: clientsStale() });
      if (gen !== editGen || saving() || r.change < daysChange) again = true; // from before a save made meanwhile
      else {
        if (r.change !== daysChange) { Object.keys(dayVisits).forEach((d) => { delete dayVisits[d]; }); daysChange = r.change; }
        for (let d = to; d >= from; d = shiftDay(d, -1)) if (d !== localToday()) dayVisits[d] = r.days[d] || [];
        if (r.clients) {
          clientList = { change: r.change, list: r.clients };
          store.set(CLIENTS_STORAGE, clientList);
          if (state.clientsLoaded) state.clientsLoaded();
        }
      }
    } catch (e) { error = e; } finally { delete lookupBusy[to]; }
    if (again) { setTimeout(() => { if (state.route === 'day') redrawList(); else loadDays(to); }, 1500); return; }
    if (state.route === 'day' && !(error && dayVisits[state.day])) { if (error) renderDay(state.day, oldScript(error)); else redrawList(); }
    else if (error && state.route === 'clients' && !clientList && state.clientsLoaded) state.clientsLoaded(oldScript(error));
  }

  const inThisMonth = (v) => !!(v && v.name && v.date && v.date.slice(0, 7) === localToday().slice(0, 7));
  // this week = Sunday to Saturday (same as weekRange_ in API.gs)
  function weekRange() {
    const d = new Date(localToday() + 'T12:00:00');
    const iso = (x) => x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
    const start = new Date(d); start.setDate(d.getDate() - d.getDay());
    const end = new Date(start); end.setDate(start.getDate() + 6);
    return [iso(start), iso(end)];
  }
  const inThisWeek = (v) => { if (!v || !v.name || !v.date) return false; const [a, b] = weekRange(); return v.date >= a && v.date <= b; };

  /** Keep the week and month totals right without re-reading the sheet. */
  function adjustMonth(prev, next) {
    if (!data.unpaid) return;
    [[data.unpaid.month, inThisMonth], [data.unpaid.week, inThisWeek]].forEach(([m, isIn]) => {
      if (!m) return;
      if (isIn(prev)) { m.total -= prev.cost || 0; m.count -= 1; }
      if (isIn(next)) { m.total += next.cost || 0; m.count += 1; }
    });
  }

  // ───────────── ₪1,000 day: streamers, once a day, on the phone that made the save ─────────────
  const PARTY_AT = 1000;
  function celebrate() {
    const day = localToday();
    if (store.get('bbl.party') === day || reduceMotion) return;
    store.set('bbl.party', day);
    setTimeout(() => {
      const sum = document.querySelector('.summary');
      const top = sum ? Math.max(40, sum.getBoundingClientRect().top + 10) : 80;
      if (sum) { sum.classList.remove('party-pop'); void sum.offsetWidth; sum.classList.add('party-pop'); }
      const fx = document.createElement('div');
      fx.className = 'party-fx';
      document.body.appendChild(fx);
      const W = window.innerWidth, H = window.innerHeight;
      const cols = ['#e8879f', '#d4a017', '#b58bd6', '#5fb89b', '#f08a5d', '#e8879f', '#4a9fd8'];
      const streamer = (c) => {
        const h = 46 + Math.random() * 30; let d = 'M5 0';
        for (let y = 8; y <= h; y += 8) d += ' Q ' + (y % 16 ? 13 : -3) + ' ' + (y - 4) + ' 5 ' + y;
        return '<svg width="18" height="' + (h + 4) + '" viewBox="-4 -2 18 ' + (h + 4) + '"><path d="' + d + '" fill="none" stroke="' + c + '" stroke-width="3.5" stroke-linecap="round"/></svg>';
      };
      const parts = [];
      [0, 1].forEach((side) => {
        const x0 = side ? W : 0, dir = side ? -1 : 1;
        for (let i = 0; i < 16; i++) {
          const el = document.createElement('div');
          el.innerHTML = '<div class="party-wig" style="animation-duration:' + (0.5 + Math.random() * 0.4).toFixed(2) + 's">' + streamer(cols[i % cols.length]) + '</div>';
          fx.appendChild(el);
          const a = (-70 + Math.random() * 55) * Math.PI / 180, sp = 5 + Math.random() * 4.5;
          parts.push({ el, x: x0, y: top, vx: dir * Math.cos(a) * sp, vy: Math.sin(a) * sp, r: Math.random() * 360, vr: (Math.random() - 0.5) * 6, s: true, life: 0 });
        }
        for (let i = 0; i < 40; i++) {
          const el = document.createElement('div'), w = 6 + Math.random() * 4;
          el.className = 'party-bit';
          el.style.width = w + 'px'; el.style.height = (w / 2) + 'px'; el.style.background = cols[(i * 3) % cols.length];
          fx.appendChild(el);
          const a = (-80 + Math.random() * 75) * Math.PI / 180, sp = 3 + Math.random() * 6.5;
          parts.push({ el, x: x0, y: top, vx: dir * Math.cos(a) * sp, vy: Math.sin(a) * sp, r: Math.random() * 360, vr: (Math.random() - 0.5) * 20, s: false, life: 0 });
        }
      });
      const step = () => {
        let alive = 0;
        for (const p of parts) {
          if (p.done) continue;
          p.life++; p.vy += 0.11; p.vx *= 0.985; p.vy *= 0.985; p.vy = Math.min(p.vy, p.s ? 1.9 : 2.6);
          p.x += p.vx; p.y += p.vy; p.r += p.vr * (p.s ? 0.15 : 1);
          const op = p.life > 170 ? Math.max(0, 1 - (p.life - 170) / 40) : 1;
          if (p.y > H + 40 || op <= 0) { p.done = true; p.el.remove(); continue; }
          alive++;
          p.el.style.transform = 'translate(' + p.x + 'px,' + p.y + 'px) rotate(' + p.r + 'deg)';
          p.el.style.opacity = op;
        }
        if (alive) requestAnimationFrame(step); else fx.remove();
      };
      requestAnimationFrame(step);
    }, 650); // just as the count-up reaches the new total
  }

  /** Put a visit into the right local lists (or take it out), then recompute today's summary. */
  function upsertLocal(v, oldId) {
    const today = localToday();
    const key = oldId || v.id;
    const prev = findLocal(key) || (v.id !== key ? findLocal(v.id) : null);
    // a visit that isn't in either list any more (e.g. just paid in full, then Google confirms) is
    // already counted in the month line; only a brand-new visit adds to it without a previous version
    if (prev || String(key).indexOf('tmp-') === 0) adjustMonth(prev ? { name: prev.name, date: prev.date, cost: prev.cost } : null, v);
    const strip = (list) => list.filter((x) => x.id !== key && x.id !== v.id);
    if (data.today) {
      const before = data.today.summary ? data.today.summary.total : 0;
      data.today.visits = strip(data.today.visits);
      if (v.name && v.date === today) data.today.visits.push(v);
      data.today.visits.sort((a, b) => (a.rowNumber || 1e9) - (b.rowNumber || 1e9));
      data.today.summary = { total: data.today.visits.reduce((s, x) => s + x.cost, 0), count: data.today.visits.length };
      if (data.today.date === today && before < PARTY_AT && data.today.summary.total >= PARTY_AT) celebrate();
    }
    updateLookedUp([key, v.id], prev || (String(key).indexOf('tmp-') === 0 ? null : v), v);
    refreshUnderlay();
    if (data.unpaid) {
      // "Paid · waiting for receipt" on the Unpaid tab
      data.unpaid.noReceipt = strip(data.unpaid.noReceipt || []);
      if (needsReceipt(v) && (!v.rowNumber || v.rowNumber >= RECEIPTS_FROM_ROW)) {
        const old = prev && prev.receiptNote && !v.receiptNote ? prev.receiptNote : null;
        if (old) v.receiptNote = old; // keep the last Finbot error until the next sync
        data.unpaid.noReceipt.push(v);
      }
      data.unpaid.noReceipt.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : (a.rowNumber || 1e9) - (b.rowNumber || 1e9));
      data.unpaid.visits = strip(data.unpaid.visits);
      if (v.name && isUnpaid(v) && (!v.rowNumber || v.rowNumber >= UNPAID_FROM_ROW)) data.unpaid.visits.push(v);
      data.unpaid.visits.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : (a.rowNumber || 1e9) - (b.rowNumber || 1e9));
    }
    persist();
  }

  function removeLocal(id) {
    const gone = findLocal(id);
    adjustMonth(gone, null);
    updateLookedUp([id], gone, null);
    if (data.today) {
      data.today.visits = data.today.visits.filter((x) => x.id !== id);
      data.today.summary = { total: data.today.visits.reduce((s, x) => s + x.cost, 0), count: data.today.visits.length };
    }
    if (data.unpaid) data.unpaid.visits = data.unpaid.visits.filter((x) => x.id !== id);
    if (data.unpaid && data.unpaid.noReceipt) data.unpaid.noReceipt = data.unpaid.noReceipt.filter((x) => x.id !== id);
    persist();
    refreshUnderlay();
  }

  function adjustStockLocal(oldList, newList) {
    data.ref.products.forEach((p) => {
      if (newList.includes(p.name) && !oldList.includes(p.name)) {
        p.quantity -= 1;
        if (p.quantity === 0) setTimeout(() => toast('Out of stock: ' + p.name), 900); // after the "Saved" message
      }
      if (oldList.includes(p.name) && !newList.includes(p.name)) p.quantity += 1;
    });
    persist();
  }

  // ───────────── background save queue ─────────────
  const queue = [];
  const idMap = {}; // temporary id → real id from Google
  const realId = (id) => idMap[id] || id;
  let queueRunning = false;

  // the ↻ icon spins only while changes are being written (or when you tap it yourself)
  let manualSync = false;
  function setBusy() {
    $refresh.classList.toggle('spinning', queueRunning || manualSync);
  }

  // ── progress strip: shows each save going through its stages ──
  const $status = document.createElement('div');
  $status.className = 'save-status';
  $status.setAttribute('role', 'status');
  $status.innerHTML = '<div class="save-status-text"></div><div class="save-status-bar"><span></span></div>';
  document.querySelector(".topbar").appendChild($status); // lives in the top bar, so it never covers the daily total
  let statusTimer = null, stageTimer = null, opsDone = 0;

  function showStage(text, progress, kind) {
    clearTimeout(statusTimer);
    $status.querySelector('.save-status-text').innerHTML = text;
    $status.querySelector('.save-status-bar span').style.width = progress + '%';
    $status.className = 'save-status show' + (kind ? ' ' + kind : '');
  }

  function hideStatus(delay) {
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => { $status.className = 'save-status'; }, delay);
  }

  // goes up with every change made on this phone; a sync that started before a change is out of date
  let editGen = 0;
  // Saves made by one tap (e.g. "new client" + "payment") share a group and go to Google in ONE request.
  let tapGroup = 0, groupOpen = false;
  function enqueue(op) {
    editGen++;
    if (!groupOpen) { groupOpen = true; tapGroup++; }
    op.group = tapGroup;
    queue.push(op);
    // start once this tap has queued all its saves
    Promise.resolve().then(() => { groupOpen = false; runQueue(); });
  }

  // our own save moved the change counter by exactly one: nothing new from the other phone, no full sync needed
  function noteOwnChange() {
    const c = api.lastChange;
    if (typeof c === 'number' && data && typeof data.change === 'number' && c === data.change + 1) { lookedUpIsCurrent(data.change, c); data.change = c; persist(); }
  }

  // The first op in the queue plus the ops queued by the same tap right after it (at most 10)
  function nextGroup() {
    const g = [queue[0]];
    while (g.length < queue.length && g.length < 10 && queue[g.length].group === queue[0].group) g.push(queue[g.length]);
    return g;
  }

  // sends several saves as one "batch" request; a new client's temporary id is swapped for the real one by Google
  let batchUnsupported = false; // the Google script hasn't been updated yet: send one by one
  async function sendGroup(ops) {
    if (!batchUnsupported) {
      const body = ops.map((op) => {
        const x = Object.assign({ action: op.action }, op.payload());
        if (op.action === 'saveVisit' && op.visitKey && String(op.visitKey).indexOf('tmp-') === 0 && !idMap[op.visitKey]) x.tempKey = op.visitKey;
        return x;
      });
      try {
        return await api('batch', { ops: body }); // { results: [...], error? }
      } catch (e) {
        if (!/Unknown action: batch/.test(e.message)) throw e;
        batchUnsupported = true;
      }
    }
    // one by one (old script): each payload is built after the save before it, so new ids are known
    const results = [];
    for (const op of ops) {
      try {
        const result = await api(op.action, op.payload());
        results.push(result);
        if (op.action === 'saveVisit' && result && result.id && String(op.visitKey).indexOf('tmp-') === 0) idMap[op.visitKey] = result.id;
      } catch (e) { return { results, error: e.message }; }
    }
    return { results };
  }

  async function runQueue() {
    if (queueRunning) return;
    queueRunning = true; setBusy();
    opsDone = 0;
    while (queue.length) {
      const ops = queue.length > 1 ? nextGroup() : [queue[0]];
      const op = ops[0];
      const total = opsDone + queue.length;
      const counter = total > 1 ? ' <small>(' + (opsDone + 1) + (ops.length > 1 ? '–' + (opsDone + ops.length) : '') + ' of ' + total + ')</small>' : '';
      const label = esc(ops.length > 1 ? ops.map((o, i) => (o.label || 'Saving').replace(i ? /^Saving / : /^$/, '')).join(' + ') : (op.label || 'Saving'));
      // stage 1: request leaves the phone; stage 2: Google is writing to the sheet
      showStage('<b>' + label + '</b>' + counter + ' · Sending…', 15);
      clearTimeout(stageTimer);
      stageTimer = setTimeout(() => showStage('<b>' + label + '</b>' + counter + ' · Updating sheet…', 70), 600);
      try {
        if (ops.length === 1) {
          const result = await api(op.action, op.payload());
          clearTimeout(stageTimer);
          queue.shift();
          opsDone++;
          noteOwnChange();
          if (op.onOk) op.onOk(result, queue.some((q) => q.visitKey && q.visitKey === op.visitKey));
        } else {
          const r = await sendGroup(ops);
          clearTimeout(stageTimer);
          const results = (r && r.results) || [];
          // confirm each save that went through, in order (same as if they had been sent one by one)
          results.forEach((result) => {
            const done = queue.shift();
            opsDone++;
            if (done.onOk) done.onOk(result, queue.some((q) => q.visitKey && q.visitKey === done.visitKey));
          });
          if (r && r.error) throw new Error(r.error);
          noteOwnChange();
        }
        // stage 3: confirmed by Google
        showStage('<b>' + label + '</b>' + counter + ' · Saved ✓', 100, 'done');
      } catch (e) {
        clearTimeout(stageTimer);
        queue.length = 0;
        showStage('<b>Not saved</b> · ' + esc(e.message), 100, 'error');
        hideStatus(5000);
        toast('Not saved: ' + e.message, true);
        queueRunning = false; setBusy();
        scheduleSync(300); // reload the real data so the screen matches the sheet again
        return;
      }
    }
    queueRunning = false; setBusy();
    hideStatus(1200);
  }

  // ───────────── sync ─────────────
  let syncing = false, syncTimer = null, lookedAhead = false;

  function scheduleSync(ms) {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => sync(), ms || 0);
  }

  // once per app open, after the lists are in: get the last two weeks and the client names ready
  function lookAhead() {
    if (lookedAhead) return;
    lookedAhead = true;
    setTimeout(() => loadDays(localToday()), 1200);
  }

  // Silent background check for changes made elsewhere (e.g. by the other phone).
  async function sync(manual) {
    if (manual === true) { manualSync = true; setBusy(); }
    if (queueRunning || syncing) { if (!syncing && !queueRunning) scheduleSync(500); if (queueRunning) { manualSync = false; setBusy(); } return; }
    syncing = true;
    const genAtStart = editGen;
    try {
      const d = await api('sync');
      // Something was saved on this phone while this sync was on its way: its answer is from before
      // that save and would wipe it off the screen. Drop it; the 10-second check fetches fresh data.
      if (queueRunning || queue.length || stockWaiting() || editGen !== genAtStart) return;
      data = { ref: d.ref, today: d.today, unpaid: d.unpaid, change: d.change, syncedAt: Date.now() };
      persist();
      // refresh the visible list (never a form, so typed text is never lost)
      if (!$modalRoot.children.length) {
        if (state.route === 'today') renderToday();
        else if (state.route === 'unpaid') renderUnpaid();
        else if (state.route === 'prices') renderPrices();
        else if (state.route === 'settings') renderSettings();
        else if (state.route === 'day') renderDay(state.day);
      }
      lookAhead();
    } catch (e) {
      // background checks stay quiet; show the error only if you tapped ↻ or today's list can't load
      if (manual === true || (state.route === 'today' && (!data.today || data.today.date !== localToday()))) toast(e.message, true);
    } finally {
      syncing = false; manualSync = false; setBusy();
    }
  }

  function applyToOpenForm(sv, visitKey) {
    if (state.form && realId(state.form.visitKey) === realId(visitKey)) state.form.apply(sv, visitKey);
    else upsertLocal(sv, visitKey);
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

  // ───────────── login ─────────────
  function logout() {
    store.del(KEY_STORAGE);
    store.del(DATA_STORAGE);
    store.del(CLIENTS_STORAGE);
    data = null; clientList = null;
    [dayVisits, clientVisits, monthVisits].forEach((m) => Object.keys(m).forEach((k) => { delete m[k]; }));
    renderLogin();
  }

  function renderLogin(message) {
    state.route = 'login';
    document.body.classList.add('login-open');
    $view.innerHTML =
      '<div class="login">' +
      '<img src="icons/logo-full.svg" alt="Beauty by Limor">' +
      '<p>Enter your personal access key to continue.</p>' +
      '<input class="input" id="keyInput" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Access key">' +
      '<button class="btn" id="loginBtn">Sign in</button>' +
      (message ? '<div class="error-text">' + esc(message) + '</div>' : '') +
      '</div>';
    const input = document.getElementById('keyInput');
    const btn = document.getElementById('loginBtn');
    const go = async () => {
      const key = input.value.trim();
      if (!key) return;
      btn.disabled = true; btn.textContent = 'Checking…';
      store.set(KEY_STORAGE, key);
      try {
        const d = await api('sync');
        data = { ref: d.ref, today: d.today, unpaid: d.unpaid, change: d.change, syncedAt: Date.now() };
        persist();
        document.body.classList.remove('login-open');
        lookAhead();
        if (location.hash === '#today') route(); else location.hash = '#today';
      } catch (e) {
        store.del(KEY_STORAGE);
        renderLogin(e.message);
      }
    };
    btn.onclick = go;
    input.onkeydown = (e) => { if (e.key === 'Enter') go(); };
  }

  // ───────────── list screens (all render synchronously from local data) ─────────────
  // same rule as the sheet side (isUnpaid_ in API.gs): not fully paid, or a past day with no service / no price
  function isUnpaid(v) {
    if (v.cost > 0) return v.status !== 'Paid';
    const noPrice = !v.services.length || v.costBlank || !(v.cost > 0);
    return !!v.date && v.date < localToday() && noPrice && !(v.services.length && v.totalPaid > 0);
  }
  const needsPrice = (v) => !(v.cost > 0);
  // rows from before the receipts script never get a receipt, so they aren't "waiting" for one
  const receiptDone = (v) => v.receipt || (v.rowNumber && v.rowNumber < RECEIPTS_FROM_ROW);

  const CHECK = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const shortDate = (iso) => iso ? new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) : '';
  const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');

  /**
   * One client card. The circle shows where the visit stands: green ✓ paid, amber initials still owes,
   * plain initials no service yet. On the right: what is paid / owed, or what's missing.
   * `where` is 'today' (amounts are the visit's cost) or 'unpaid' (amounts are what's left, with the date).
   */
  function cardHtml(v, where) {
    const noService = !v.services.length && !(v.cost > 0); // (some old rows have a price but no service)
    const noPrice = !noService && needsPrice(v);
    const paid = !noService && !noPrice && v.status === 'Paid';
    const settled = receiptDone(v);
    const left = Math.max(v.balance, 0);
    let state, right;
    if (noService) {
      state = 'none';
      right = '<span class="svc-pill">+ Service</span>';
    } else if (noPrice) {
      state = 'owes';
      right = '<div class="card-amount owes">No price<small>add the amount</small></div>';
    } else if (paid) {
      // green ✓ = paid and the receipt exists; yellow ✓ = paid, receipt not made yet
      state = settled ? 'paid' : 'paid pending';
      right = '<div class="card-amount">' + money(v.cost) + '<small class="paid' + (settled ? '' : ' pending') + '">' + (settled ? 'Paid' : 'Paid · no receipt') + '</small></div>';
    } else {
      state = 'owes';
      right = '<div class="card-amount owes">' + money(left) + '<small>' + (v.totalPaid > 0 ? 'of ' + money(v.cost) + ' left' : 'owes all') + '</small></div>';
    }
    const services = noService ? 'No service yet' : v.services.join(', ') || 'No service listed';
    const sub = where === 'unpaid' ? [shortDate(v.date), services].filter(Boolean).join(' · ') : services;
    return '<button class="card"' + (v.id ? ' data-id="' + esc(v.id) + '"' : ' disabled') + '>' +
      '<div class="avatar ' + state + '"' + (paid ? ' aria-label="' + (settled ? (v.receipt ? 'Paid, receipt made' : 'Paid') : 'Paid, no receipt yet') + '">' + CHECK : '>' + esc(initials(v.name))) + '</div>' +
      '<div class="card-main"><div class="card-name"><bdi>' + esc(v.name) + '</bdi></div>' +
      '<div class="card-sub">' + esc(sub) + '</div></div>' + right +
      '</button>';
  }

  // a visit's address; `from` is the screen to go back to: today, unpaid, day/2026-12-24, clients/<name>, report/2026-12/…
  const visitHash = (id, from) => '#visit/' + encodeURIComponent(id) + '?from=' + encodeURIComponent(from);

  function bindCards(from) {
    $view.querySelectorAll('.card[data-id]').forEach((c) => {
      c.onclick = () => { location.hash = visitHash(c.dataset.id, from); };
    });
    if (sheet.open) placeStrip();
  }

  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ───────────── the visit sheet ─────────────
  const sheet = { open: false, id: null, under: null, closeToken: 0 };
  const EASE = 'cubic-bezier(0.22,1,0.36,1)';

  function showSheet(under) {
    sheet.under = under;
    if (sheet.open) return;
    sheet.open = true;
    sheet.fresh = true; // first placement happens without the size animation
    sheet.closeToken++;
    window.scrollTo(0, 0);
    document.body.classList.add('sheet-open');
    $sheetLayer.classList.add('open');
    $sheet.style.transform = '';
    if (!reduceMotion) {
      $sheet.animate([{ opacity: 0, transform: 'translateY(14px) scale(.94)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: EASE });
      $sheetCatch.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
    } else {
      $sheet.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150 });
    }
  }

  function hideSheet(fromOffset) {
    if (!sheet.open) return;
    sheet.open = false; sheet.id = null;
    document.body.classList.remove('sheet-open', 'sheet-full');
    const token = ++sheet.closeToken;
    const done = () => {
      if (token !== sheet.closeToken) return; // reopened meanwhile
      $sheetLayer.classList.remove('open');
      $sheet.style.transform = '';
      $sheetHead.innerHTML = ''; $sheetBody.innerHTML = ''; $sheetFoot.innerHTML = '';
    };
    const off = fromOffset || 0;
    const out = reduceMotion
      ? [{ opacity: 1 }, { opacity: 0 }]
      : [{ opacity: 1, transform: 'translateY(' + off + 'px)' }, { opacity: 0, transform: 'translateY(' + (off + 14) + 'px) scale(.95)' }];
    $sheetCatch.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 180, easing: 'ease-in', fill: 'forwards' });
    $sheet.animate(out, { duration: reduceMotion ? 150 : 180, easing: 'cubic-bezier(0.4,0,1,1)', fill: 'forwards' })
      .finished.then(() => { $sheet.getAnimations().forEach((a) => a.cancel()); $sheetCatch.getAnimations().forEach((a) => a.cancel()); done(); });
  }

  /** The popup and its frosted backdrop start just below the daily total, so the total stays sharp. */
  function placeStrip() {
    if (!sheet.open) return;
    const topbarBottom = document.querySelector('.topbar').getBoundingClientRect().bottom;
    const total = $view.querySelector('.summary:not(.rep-hero)');
    const top = Math.round(total ? Math.max(total.getBoundingClientRect().bottom + 8, topbarBottom) : topbarBottom);
    $sheetLayer.style.setProperty('--sheet-top', Math.min(top, window.innerHeight * 0.4) + 'px');
  }

  function drawUnder(under) {
    if (under === 'unpaid') renderUnpaid();
    else if (under.indexOf('day/') === 0) renderDay(under.slice(4));
    else if (under.indexOf('clients') === 0) renderClients();
    else if (under.indexOf('report/') === 0) renderReport(under.split('/')[1]);
    else renderToday();
  }

  /** Re-draw the list behind the sheet (new amounts, a new card, the climbing total) */
  let underlayQueued = false;
  function refreshUnderlay() {
    if (!sheet.open || underlayQueued) return;
    underlayQueued = true;
    requestAnimationFrame(() => {
      underlayQueued = false;
      if (!sheet.open) return;
      drawUnder(sheet.under);
      if (state.formPreview) state.formPreview();
    });
  }

  // close: tap the list above the sheet, or drag the sheet down by its handle / header
  $sheetCatch.addEventListener('click', () => { const b = document.getElementById('back'); if (b) b.click(); });
  (function dragToClose() {
    let sy = null, t0 = 0, pid = null, dy = 0;
    const onDown = (e) => {
      if (!e.target.closest('.sheet-grab, .sheet-head') || e.target.closest('input, textarea, select, button')) return;
      sy = e.clientY; t0 = performance.now(); pid = e.pointerId; dy = 0;
      try { $sheet.setPointerCapture(pid); } catch (err) { /* ignore */ }
    };
    const onMove = (e) => {
      if (sy === null || e.pointerId !== pid) return;
      dy = Math.max(0, e.clientY - sy);
      $sheet.style.transform = 'translateY(' + dy + 'px)';
    };
    const onUp = async (e) => {
      if (sy === null || e.pointerId !== pid) return;
      const ms = performance.now() - t0;
      sy = null; pid = null;
      if (dy > 90 || (dy > 20 && dy / Math.max(ms, 1) > 0.5)) {
        sheet.dragOffset = dy;
        const b = document.getElementById('back');
        if (b) await b.onclick();
        await new Promise((r) => setTimeout(r, 60)); // closing happens on the next tick
        if (sheet.open) springBack();
      } else springBack();
    };
    const springBack = () => {
      const from = dy; dy = 0; $sheet.style.transform = '';
      if (from && !reduceMotion) $sheet.animate([{ transform: 'translateY(' + from + 'px)' }, { transform: 'translateY(0)' }], { duration: 220, easing: EASE });
    };
    $sheet.addEventListener('pointerdown', onDown);
    $sheet.addEventListener('pointermove', onMove);
    $sheet.addEventListener('pointerup', onUp);
    $sheet.addEventListener('pointercancel', onUp);
  })();

  // typing (name, notes, numbers): give the sheet the whole screen so the keyboard doesn't squeeze it
  $sheet.addEventListener('focusin', (e) => { if (e.target.matches('input:not([type=date]), textarea')) document.body.classList.add('sheet-full'); });
  $sheet.addEventListener('focusout', () => {
    setTimeout(() => { if (!$sheet.contains(document.activeElement)) document.body.classList.remove('sheet-full'); }, 50);
  });

  function skeleton(n) {
    let s = '<div class="cards">';
    for (let i = 0; i < n; i++) s += '<div class="skeleton"></div>';
    return s + '</div>';
  }

  // ── count-up: the daily total climbs (or drops) to its new value instead of jumping ──
  const counter = { total: null, count: null, date: null, raf: 0 };
  function countTo(total, count, date) {
    const startTotal = counter.date === date && counter.total !== null ? counter.total : total;
    const startCount = counter.date === date && counter.count !== null ? counter.count : count;
    return { from: startTotal, fromCount: startCount, run() {
      cancelAnimationFrame(counter.raf);
      const elT = document.getElementById('todayTotal'), elC = document.getElementById('todayCount');
      counter.date = date;
      if ((startTotal === total && startCount === count) || reduceMotion) {
        counter.total = total; counter.count = count;
        if (elT) elT.textContent = money(total);
        if (elC) elC.textContent = count;
        return;
      }
      const ms = 700, t0 = performance.now();
      const step = (now) => {
        const t = Math.min(1, (now - t0) / ms);
        const e = 1 - Math.pow(1 - t, 3); // fast start, gentle stop
        counter.total = Math.round(startTotal + (total - startTotal) * e);
        counter.count = Math.round(startCount + (count - startCount) * e);
        if (elT) elT.textContent = money(counter.total);
        if (elC) elC.textContent = counter.count;
        if (t < 1) counter.raf = requestAnimationFrame(step);
      };
      counter.raf = requestAnimationFrame(step);
    } };
  }

  function renderToday() {
    const d = data.today;
    if (!d || d.date !== localToday()) {
      // new day: start from an empty list right away (no waiting); the sync fills it in a moment
      data.today = { date: localToday(), summary: { total: 0, count: 0 }, visits: [] };
      persist();
      scheduleSync(0);
      renderToday();
      return;
    }
    const shownTotal = countTo(d.summary.total, d.summary.count, d.date);
    const list = d.visits.length
      ? '<div class="cards">' + d.visits.map(todayCardHtml).join('') + '</div>'
      : '<div class="empty">No clients today yet.<br><a class="btn small" href="#new">Add client</a></div>';
    const u = data.unpaid || {};
    const row = (total, count, label, href) => '<' + (href ? 'a href="' + href + '"' : 'div') + ' class="tot-row' + (href ? ' tot-link' : '') + '"><span class="tot">' + (total === null ? '—' : money(total)) + '</span>' +
      '<span class="tot-n">' + (count === null ? '' : plural(count, 'client')) + '</span><span class="tot-l">' + esc(label) + '<i></i></span></' + (href ? 'a' : 'div') + '>';
    $view.innerHTML =
      // Today / this week / this month, all the same look; tap to fold down to just today (remembered)
      '<div class="summary sticky totals' + (totalsOpen ? ' open' : '') + '">' +
      '<button type="button" class="tot-row tot-today" aria-expanded="' + totalsOpen + '" aria-label="Show or hide the week and month totals">' +
      '<span class="tot" id="todayTotal">' + money(shownTotal.from) + '</span>' +
      '<span class="tot-n"><span id="todayCount">' + shownTotal.fromCount + '</span> ' + (d.summary.count === 1 ? 'client' : 'clients') + '</span>' +
      '<span class="tot-l">Today<i><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></i></span></button>' +
      '<div class="tot-more">' +
      row(u.week ? u.week.total : null, u.week ? u.week.count : null, 'This week') +
      row(u.month ? u.month.total : null, u.month ? u.month.count : null, monthName(localToday()), '#report') +
      '</div></div>' +
      dayNav(d.date) + list;
    bindDayNav(d.date);
    const box = $view.querySelector('.totals');
    box.querySelector('.tot-today').onclick = () => {
      totalsOpen = !totalsOpen; store.set('bbl.totalsOpen', totalsOpen);
      box.classList.toggle('open', totalsOpen);
      box.querySelector('.tot-today').setAttribute('aria-expanded', totalsOpen);
      if (sheet.open) placeStrip();
    };
    bindCards('today');
    bindSwipePay();
    shownTotal.run();
  }

  // ───────────── earlier days: ‹ › under the totals, or pick a date ─────────────
  const CHEV = (d) => '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + d + '"/></svg>';
  function dayNav(date) {
    const isToday = date === localToday();
    return '<div class="day-nav">' +
      '<button type="button" class="icon-btn" id="dayPrev" aria-label="Day before">' + CHEV('M15 18l-6-6 6-6') + '</button>' +
      '<label class="day-pick"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4"/></svg>' +
      '<span>' + (isToday ? 'Earlier days' : esc(shortDate(date))) + '</span>' +
      '<input type="date" id="dayPick" aria-label="Choose a day" max="' + localToday() + '" value="' + esc(date) + '"></label>' +
      '<button type="button" class="icon-btn" id="dayNext" aria-label="Day after"' + (isToday ? ' disabled' : '') + '>' + CHEV('M9 18l6-6-6-6') + '</button></div>';
  }
  function bindDayNav(date) {
    const go = (d) => {
      if (!d || d === date) return;
      const to = d >= localToday() ? '#today' : '#day/' + d;
      // stepping through days doesn't pile up behind the phone's back button
      if (state.route === 'day') location.replace(to); else location.hash = to;
    };
    const pick = document.getElementById('dayPick');
    document.getElementById('dayPrev').onclick = () => go(shiftDay(date, -1));
    document.getElementById('dayNext').onclick = () => go(shiftDay(date, 1));
    pick.onclick = () => { try { pick.showPicker(); } catch (e) { /* opens by itself */ } };
    pick.onchange = () => go(pick.value);
  }

  function renderDay(date, error) {
    const visits = dayVisits[date];
    const total = visits ? visits.reduce((t, v) => t + v.cost, 0) : null;
    $view.innerHTML =
      '<div class="summary sticky totals"><div class="tot-row"><span class="tot">' + (visits ? money(total) : '—') + '</span>' +
      '<span class="tot-n">' + (visits ? plural(visits.length, 'client') : '') + '</span><span class="tot-l">' + esc(dayTitle(date)) + '</span></div></div>' +
      dayNav(date) +
      (visits
        ? (visits.length ? '<div class="cards">' + visits.map((v) => v.id ? todayCardHtml(v) : cardHtml(v, 'today')).join('') + '</div>' : '<div class="empty">No clients on this day.</div>')
        : error ? '<div class="empty">' + esc(error) + '<br><button type="button" class="btn small" id="dayRetry">Try again</button></div>' : skeleton(4));
    bindDayNav(date);
    bindCards('day/' + date);
    bindSwipePay();
    const retry = document.getElementById('dayRetry');
    if (retry) retry.onclick = () => renderDay(date);
    if (error) return;
    if (!visits || daysChange < sheetChange()) loadDays(date);
    else if (!dayVisits[shiftDay(date, -3)]) loadDays(shiftDay(date, -1)); // near the end of what's here: get the next two weeks ready
  }
  const dayTitle = (date) => date === shiftDay(localToday(), -1) ? 'Yesterday' : new Date(date + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'long' });

  // ───────────── clients: search, and one page per client ─────────────
  /** Clients whose name (or a word in it) starts with q come first, then names that contain it; recent clients first. */
  function findClients(q, limit) {
    const k = methodKey(q), out = [];
    ((clientList && clientList.list) || []).forEach((c) => {
      const n = methodKey(c[0]);
      const rank = n.startsWith(k) ? 0 : (' ' + n).includes(' ' + k) ? 1 : n.includes(k) ? 2 : -1;
      if (rank >= 0) out.push([rank, c]);
    });
    out.sort((a, b) => a[0] - b[0] || (a[1][2] > b[1][2] ? -1 : a[1][2] < b[1][2] ? 1 : 0));
    return { total: out.length, list: out.slice(0, limit).map((x) => x[1]) };
  }
  const clientSub = (c) => [plural(c[1], 'visit'), c[2] ? 'last ' + dateLabel(c[2]) : '', c[3] ? 'usually ' + c[3] : ''].filter(Boolean).join(' · ');
  // "3 Dec", with the year when it isn't this year
  const dateLabel = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', Object.assign({ day: 'numeric', month: 'short' }, iso.slice(0, 4) === localToday().slice(0, 4) ? {} : { year: 'numeric' }));

  let clientQuery = '';
  function renderClients() {
    $view.innerHTML = '<div class="prod-search cl-search"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>' +
      '<input type="search" id="clSearch" dir="auto" placeholder="Search clients" autocomplete="off" value="' + esc(clientQuery) + '"></div><div id="clList"></div>';
    const input = document.getElementById('clSearch');
    const draw = (error) => {
      const box = document.getElementById('clList');
      if (!box) return;
      if (!clientList) {
        box.innerHTML = error ? '<div class="empty">' + esc(error) + '</div>' : skeleton(6);
        return;
      }
      const r = findClients(clientQuery, 50);
      box.innerHTML = r.list.length
        ? '<div class="cards">' + r.list.map((c) => '<button type="button" class="card" data-client="' + esc(c[0]) + '"><div class="avatar none">' + esc(initials(c[0])) + '</div>' +
            '<div class="card-main"><div class="card-name"><bdi>' + esc(c[0]) + '</bdi></div><div class="card-sub">' + esc(clientSub(c)) + '</div></div></button>').join('') + '</div>' +
          (r.total > r.list.length ? '<p class="hint cl-more">Showing 50 of ' + r.total + '. Type a name to find the others.</p>' : '')
        : '<div class="empty">No client with this name.</div>';
      box.querySelectorAll('[data-client]').forEach((b) => { b.onclick = () => { location.hash = '#clients/' + encodeURIComponent(b.dataset.client); }; });
    };
    input.oninput = () => { clientQuery = input.value; draw(); };
    state.clientsLoaded = draw;
    draw();
    if (clientsStale()) loadDays(localToday());
  }

  /**
   * One client's page: what they usually have, how they pay, what they owe, and every visit.
   * onClose: after ✕ or a tap outside. onVisit(id): a past visit was tapped.
   */
  function showClient(name, onClose, onVisit) {
    const key = methodKey(name);
    const wrap = document.createElement('div');
    wrap.className = 'backdrop';
    wrap.innerHTML = '<div class="sheet client-page" role="dialog" aria-modal="true" aria-label="Client"></div>';
    const box = wrap.firstChild;
    let error = '';
    wrap.addEventListener('click', (e) => { if (e.target === wrap || e.target.closest('.close-btn')) onClose(); });
    const draw = () => {
      const c = clientVisits[key], info = clientInfo(name);
      const visits = c && c.visits;
      const first = visits && visits.length ? visits[visits.length - 1].date : '';
      const usual = (c && c.usual) || (info && info.usual);
      const method = ((data.ref && data.ref.lastMethods) || {})[key];
      const fact = (label, value, cls) => value ? '<div class="cl-fact"><span>' + label + '</span><b' + (cls ? ' class="' + cls + '"' : '') + '><bdi>' + esc(value) + '</bdi></b></div>' : '';
      // the same rule as the Unpaid list
      const owes = visits ? visits.filter((v) => v.cost > 0 && isUnpaid(v) && (!v.rowNumber || v.rowNumber >= UNPAID_FROM_ROW)).reduce((t, v) => t + Math.max(v.balance, 0), 0) : 0;
      const at = box.scrollTop;
      box.innerHTML =
        '<div class="cl-head"><div><h2><bdi>' + esc((info && info.name) || name) + '</bdi></h2><p>' +
        (visits || info ? esc(plural(visits ? visits.length : info.visits, 'visit')) + (first ? ' since ' + esc(dateLabel(first)) : '') : '') + '</p></div>' +
        '<button type="button" class="close-btn" aria-label="Close"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>' +
        '<div class="cl-facts">' + fact('Usual service', usual) + fact('Last paid with', method) +
        fact('Spent in total', visits && visits.length ? money(visits.reduce((t, v) => t + v.cost, 0)) : '', 'cl-money') + fact('Owes', owes > 0 ? money(owes) : '', 'owes') + '</div>' +
        (visits
          ? '<div class="section-title">Visits</div><div class="group cl-visits">' + visits.map((v) => {
              const unpaid = v.cost > 0 && v.status !== 'Paid';
              return '<button type="button" class="cl-visit"' + (v.id ? ' data-visit="' + esc(v.id) + '"' : ' disabled') + '>' +
                '<span class="cl-date">' + esc(v.date ? dateLabel(v.date) : 'No date') + '</span>' +
                '<span class="cl-what"><b>' + esc(v.services.join(', ') || (v.cost > 0 ? 'No service listed' : 'No service yet')) + '</b>' +
                (v.products.length ? '<small dir="auto">' + esc(v.products.join(', ')) + '</small>' : '') +
                (v.notes ? '<small class="cl-note" dir="auto">' + esc(v.notes) + '</small>' : '') + '</span>' +
                '<span class="cl-amt' + (unpaid ? ' owes' : '') + '">' + (v.cost > 0 ? money(v.cost) : '—') + (unpaid ? '<small>' + money(v.balance) + ' left</small>' : '') + '</span></button>';
            }).join('') + '</div>'
          : error ? '<div class="empty">' + esc(error) + '</div>' : skeleton(3));
      box.scrollTop = at;
      box.querySelectorAll('[data-visit]').forEach((b) => { b.onclick = () => onVisit(b.dataset.visit); });
    };
    $modalRoot.appendChild(wrap);
    draw();
    const load = async () => {
      const gen = editGen;
      try {
        const r = await api('client', { name });
        if (gen !== editGen || saving()) { if (wrap.isConnected) setTimeout(load, 1500); return; }
        clientVisits[key] = { change: r.change, visits: r.visits, usual: r.usual };
      } catch (e) { error = oldScript(e); }
      if (wrap.isConnected) draw();
    };
    if (!clientVisits[key] || clientVisits[key].change < sheetChange()) load();
    return () => wrap.remove();
  }

  function renderUnpaid() {
    const d = data.unpaid;
    if (!d) { $view.innerHTML = skeleton(5); scheduleSync(0); return; }
    const waiting = d.noReceipt || [];
    $view.innerHTML =
      (d.visits.length
        ? '<p class="list-hint">Swipe a card left when the client pays, right to delete.</p>' +
          '<div class="cards">' + d.visits.map(swipeCardHtml).join('') + '</div>'
        : '<div class="empty">Everyone has paid.</div>') +
      (waiting.length
        ? '<h2 class="section-title rcpt-title">Paid · waiting for receipt <span>' + waiting.length + '</span></h2>' +
          '<div class="cards">' + waiting.map((v) =>
            '<div class="rcpt-item">' + cardHtml(v, 'unpaid') +
            '<div class="rcpt-row">' +
            (v.receiptNote ? '<span class="rcpt-note" dir="auto">' + esc(v.receiptNote.split('\n')[0]) + '</span>' : '<span class="rcpt-note muted">Not sent to Finbot yet</span>') +
            '<button type="button" class="btn small rcpt-btn" data-rcpt="' + esc(v.id) + '"' + (receiptBusy[v.id] ? ' disabled>Creating…' : '>Create receipt') + '</button>' +
            '</div></div>').join('') + '</div>'
        : '');
    bindCards('unpaid');
    bindSwipePay();
    $view.querySelectorAll('[data-rcpt]').forEach((b) => { b.onclick = () => createReceipt(b.dataset.rcpt); });
  }

  /** Paid in full through payments, but the Finbot receipt isn't made yet (same rule as Code.gs). */
  function needsReceipt(v) {
    return !!v.name && v.cost > 0 && !v.receipt && (v.payments || []).length > 0 && v.totalPaid >= v.cost - 0.005;
  }

  // "Create receipt": runs the receipts script for this one visit. A real document, so: asks first,
  // waits for any save of this phone to reach the sheet, and the button can't be tapped twice.
  const receiptBusy = {};
  async function createReceipt(id) {
    const v = findLocal(id);
    if (!v || receiptBusy[id]) return;
    if (queue.length || queueRunning || stockWaiting() || String(realId(id)).indexOf('tmp-') === 0) {
      toast('Still saving: try again in a moment', true);
      return;
    }
    if (!(await confirmSheet('Create the receipt?', 'A real חשבונית מס קבלה for ' + v.name + ' (' + money(v.cost) + ') is made in Finbot and sent to the client.', 'Create receipt'))) return;
    receiptBusy[id] = true;
    if (state.route === 'unpaid') renderUnpaid();
    try {
      const r = await api('createReceipt', { id: realId(id) });
      if (!r.created) r.visit.receiptNote = r.note;
      upsertLocal(r.visit, id);
      if (r.created) toast('Receipt created ✓'); else toast(r.note, true);
    } catch (e) {
      toast(e.message, true);
    } finally {
      delete receiptBusy[id];
      if (state.route === 'unpaid' && !$modalRoot.children.length) renderUnpaid();
      if (state.route === 'today' && !$modalRoot.children.length) renderToday();
    }
  }

  // ───────────── swipe a card left to pay in full ─────────────
  // Unpaid: the card opens on 3 payment methods. Today: a client with no service yet opens on
  // 3 services, and tapping one swaps them for the 3 payment methods (a client who already has a
  // service goes straight to the methods). Which 3 are shown is chosen in Settings.
  const SWIPE_BTN = 64, SWIPE_GAP = 6;
  const swipeWidth = (n) => n * SWIPE_BTN + Math.max(n - 1, 0) * SWIPE_GAP;
  let swipeOpenId = null;

  // the kind of a method, for its icon and colour on the swipe buttons
  function methodKind(m) {
    const k = String(m).toLowerCase();
    if (k.includes('cash')) return 'cash';
    if (k.includes('paybox')) return 'paybox';
    if (k.includes('gift')) return 'gift';
    if (k.includes('bit')) return 'bit';
    if (k.includes('bank') || k.includes('transfer')) return 'bank';
    if (k.includes('card') || k.includes('credit')) return 'credit'; // not 'card': that's the client card's class
    return 'other';
  }
  const methodButtons = (methods, amount) => methods.map((m) =>
    '<button type="button" class="swipe-act ' + methodKind(m) + '" data-m="' + esc(m) + '" aria-label="Paid ' +
    esc(money(amount)) + ' with ' + esc(m) + '">' + methodIcon(m) + '<span>' + esc(m) + '</span></button>').join('');
  const priceOf = (s) => { const p = ((data.ref && data.ref.prices) || []).find((x) => x.service === s); return p ? Number(p.price) || 0 : 0; };

  function swipeCardHtml(v) {
    const methods = settingsList('unpaidMethods');
    const canPay = !needsPrice(v) && v.balance > 0; // else there's nothing to pay in full yet
    return '<div class="swipe-wrap" data-sw="' + esc(v.id) + '" data-n="' + (canPay ? methods.length : 0) + '">' + DELETE_STRIP + '<div class="swipe-acts">' +
      (canPay ? methodButtons(methods, v.balance) : '') + '</div>' + cardHtml(v, 'unpaid') + '</div>';
  }

  const serviceButtons = (services) => services.map((s) => '<button type="button" class="swipe-act svc" data-s="' + esc(s) + '" aria-label="' + esc(s) + ', ' + esc(money(priceOf(s))) + '">' +
    '<b dir="auto">' + esc(s) + '</b><small>' + esc(money(priceOf(s))) + '</small></button>').join('');
  // step 2 starts with a small ‹ button: back to the services (picked the wrong one)
  const BACK_W = 40;
  const BACK_BTN = '<button type="button" class="swipe-act swipe-back" aria-label="Back to services"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg></button>';

  // Today, earlier days and Unpaid: every card can also be swiped right, which uncovers this red strip and asks to delete
  const DELETE_AT = 90; // how far right (px) the card must be let go to ask
  const DELETE_STRIP = '<div class="swipe-del" aria-hidden="true"><span><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/></svg>Delete</span></div>';

  function todayCardHtml(v) {
    const methods = settingsList('todayMethods');
    let n = 0, buttons = '';
    if (methods.length && !v.services.length && needsPrice(v)) {
      const services = settingsList('todayServices');
      n = services.length; buttons = serviceButtons(services);
    } else if (methods.length && !needsPrice(v) && v.balance > 0 && v.status !== 'Paid') { // (old visits can be marked Paid without a payment)
      n = methods.length; buttons = methodButtons(methods, v.balance);
    }
    return '<div class="swipe-wrap" data-sw="' + esc(v.id) + '" data-n="' + n + '">' + DELETE_STRIP +
      '<div class="swipe-acts">' + buttons + '</div>' + cardHtml(v, 'today') + '</div>';
  }

  function bindSwipePay() {
    swipeOpenId = null;
    $view.querySelectorAll('.swipe-wrap').forEach((wrap) => {
      const card = wrap.querySelector('.card');
      const acts = wrap.querySelector('.swipe-acts');
      const id = wrap.dataset.sw;
      const canDelete = !!wrap.querySelector('.swipe-del');
      const width = () => swipeWidth(Number(wrap.dataset.n)) + (acts.classList.contains('step2') ? BACK_W + SWIPE_GAP : 0);
      let sx = null, sy = 0, pid = null, decided = false, dragging = false, base = 0, dx = 0, moved = false;
      const place = (x, animate) => { card.style.transition = animate ? '' : 'none'; card.style.transform = x ? 'translateX(' + x + 'px)' : ''; };
      // the swipe starts only on the card itself; anywhere else the page behaves as before
      card.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        sx = e.clientX; sy = e.clientY; pid = e.pointerId; decided = false; dragging = false; moved = false;
        base = swipeOpenId === id ? -width() : 0;
      });
      card.addEventListener('pointermove', (e) => {
        if (sx === null || e.pointerId !== pid) return;
        dx = e.clientX - sx; const dy = e.clientY - sy;
        if (!decided) {
          if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
          decided = true;
          dragging = Math.abs(dx) > Math.abs(dy) * 1.2; // mostly sideways = swipe; up/down = normal scrolling
          if (!dragging) { sx = null; return; }
          if (swipeOpenId && swipeOpenId !== id) closeSwipe();
          try { card.setPointerCapture(pid); } catch (err) { /* ignore */ }
        }
        moved = true;
        const w = width(); // 0 = nothing to pay here, so the card doesn't move left
        const x = Math.max(w ? -w - 30 : 0, Math.min(canDelete && !base ? DELETE_AT + 50 : 0, base + dx));
        wrap.classList.toggle('deleting', x > 0);
        wrap.classList.toggle('armed', x >= DELETE_AT);
        place(x, false);
      });
      const end = (e) => {
        if (sx === null || e.pointerId !== pid) return;
        sx = null;
        if (!dragging) return;
        if (e.type === 'pointerup' && wrap.classList.contains('armed')) { askSwipeDelete(id, wrap, place); return; }
        const open = width() > 0 && base + dx < -width() / 2;
        swipeOpenId = open ? id : null;
        place(open ? -width() : 0, true);
      };
      card.addEventListener('pointerup', end);
      card.addEventListener('pointercancel', end);
      // a swipe is not a tap; tapping an open card closes it instead of opening the visit
      card.addEventListener('click', (e) => {
        if (moved) { e.stopImmediatePropagation(); e.preventDefault(); moved = false; return; } // the click that ends a swipe
        if (swipeOpenId === id) { e.stopImmediatePropagation(); e.preventDefault(); closeSwipe(); }
      }, true);
      const bindMethods = (onPick) => acts.querySelectorAll('[data-m]').forEach((b) => { b.onclick = () => onPick(b.dataset.m); });
      // Today, no service yet: a service first, then the payment methods for its price
      const slideIn = (from) => { if (!reduceMotion) acts.animate([{ opacity: 0, transform: 'translateX(' + from + 'px)' }, { opacity: 1, transform: 'none' }], { duration: 180, easing: EASE }); };
      const bindServices = () => acts.querySelectorAll('[data-s]').forEach((b) => {
        b.onclick = () => {
          const svc = b.dataset.s;
          const methods = settingsList('todayMethods');
          acts.innerHTML = BACK_BTN + methodButtons(methods, priceOf(svc));
          acts.classList.add('step2');
          slideIn(12);
          wrap.dataset.n = methods.length;
          place(-width(), true);
          bindMethods((m) => quickServiceAndPay(id, svc, m));
          acts.querySelector('.swipe-back').onclick = () => {
            const services = settingsList('todayServices');
            acts.innerHTML = serviceButtons(services);
            acts.classList.remove('step2');
            slideIn(-12);
            wrap.dataset.n = services.length;
            place(-width(), true);
            bindServices();
          };
        };
      });
      bindServices();
      bindMethods((m) => quickPayInFull(id, m));
    });
  }

  // swiped right far enough: the card waits, half open, while the pop-up asks
  function askSwipeDelete(id, wrap, place) {
    const find = () => findLocal(realId(id)) || findLocal(id);
    const v = find();
    const back = () => {
      place(0, true);
      setTimeout(() => { wrap.classList.remove('deleting', 'armed'); redrawList(); }, 260); // also shows anything synced meanwhile
    };
    if (!v) { back(); return; }
    place(DELETE_AT, true);
    confirmDelete(v).then((ok) => {
      if (!ok) { back(); return; }
      const cur = find();
      if (cur) { deleteVisitNow(cur); toast('Deleted'); }
      redrawList();
    });
  }

  /** The pop-up in the middle of the screen. Anything but OK (Go back, a tap outside, Esc) keeps the client. */
  function confirmDelete(v) {
    return new Promise((resolve) => {
      const paid = (v.payments || []).reduce((t, p) => t + (Number(p.amount) || 0), 0);
      const wrap = document.createElement('div');
      wrap.className = 'backdrop center';
      wrap.innerHTML = '<div class="ask" role="alertdialog" aria-modal="true" aria-labelledby="askTitle" aria-describedby="askText">' +
        '<h2 id="askTitle">Are you sure you want to delete this client permanently?</h2>' +
        '<div id="askText"><p class="ask-who"><bdi>' + esc(v.name) + '</bdi></p>' +
        '<p>' + (v.date === localToday() || !v.date ? 'Today\'s visit' : 'The visit on ' + esc(shortDate(v.date))) + ' is deleted from the sheet and can\'t be brought back.</p>' +
        (paid > 0 ? '<p class="ask-warn">The ' + esc(money(paid)) + ' already paid is deleted too.</p>' : '') +
        (v.receipt ? '<p class="ask-warn">The receipt stays in Finbot and isn\'t cancelled.</p>' : '') + '</div>' +
        '<div class="ask-btns"><button type="button" class="btn secondary" data-back>Go back</button>' +
        '<button type="button" class="btn ask-ok" data-ok>OK</button></div></div>';
      const done = (ok) => { document.removeEventListener('keydown', onKey); window.removeEventListener('hashchange', onNav); wrap.remove(); resolve(ok); };
      const onKey = (e) => { if (e.key === 'Escape') done(false); };
      const onNav = () => done(false); // the phone's back button
      wrap.addEventListener('click', (e) => { if (e.target === wrap) done(false); });
      wrap.querySelector('[data-back]').onclick = () => done(false);
      wrap.querySelector('[data-ok]').onclick = () => done(true);
      document.addEventListener('keydown', onKey);
      window.addEventListener('hashchange', onNav);
      $modalRoot.appendChild(wrap);
      wrap.querySelector('[data-back]').focus({ preventScroll: true });
    });
  }

  /** Deletes the visit's row and its payments: off the screen now, from the sheet in the background. */
  function deleteVisitNow(visit) {
    const key = visit.id;
    hideUndo(); // an Undo for a payment on this visit has nothing left to undo
    adjustStockLocal(visit.products, []);
    removeLocal(key);
    enqueue({ action: 'deleteVisit', label: 'Deleting ' + visit.name, visitKey: key, payload: () => ({ id: realId(key) }) });
  }

  function closeSwipe() {
    const wrap = swipeOpenId && $view.querySelector('.swipe-wrap[data-sw="' + CSS.escape(swipeOpenId) + '"]');
    const w = wrap && wrap.querySelector('.card');
    if (w) { w.style.transition = ''; w.style.transform = ''; }
    // a Today card that was on its payment step goes back to the services next time
    if (wrap && wrap.querySelector('.swipe-acts.step2')) setTimeout(redrawList, 260);
    swipeOpenId = null;
  }
  // a tap anywhere else closes an open card
  document.addEventListener('pointerdown', (e) => { if (swipeOpenId && !e.target.closest('.swipe-wrap[data-sw="' + CSS.escape(swipeOpenId) + '"]')) closeSwipe(); }, true);

  function redrawList() {
    if (sheet.open || $modalRoot.children.length) return;
    if (state.route === 'unpaid') renderUnpaid(); else if (state.route === 'today') renderToday(); else if (state.route === 'day') renderDay(state.day);
  }

  // the visit as it is now on the phone (the sheet's answer may have replaced the object since)
  const currentVisit = (key, fallback) => findLocal(realId(key)) || findLocal(key) || fallback;
  const withoutPayment = (list, pay) => list.filter((p) => p !== pay && realId(p.id) !== realId(pay.id));

  function quickPayInFull(id, method) {
    const v = findLocal(id);
    if (!v || needsPrice(v) || !(v.balance > 0)) return;
    const amount = v.balance;
    const pay = { id: tempId('tmpP-'), method, amount, date: localToday() };
    v.payments.push(pay);
    finishVisit(v); rememberMethod(v.name, method); upsertLocal(v);
    const visitKey = v.id;
    enqueue({
      action: 'savePayment', visitKey, label: 'Saving payment ' + money(amount),
      payload: () => ({ payment: { id: null, visitId: realId(visitKey), method, amount, date: pay.date } }),
      onOk: (sv, morePending) => { idMap[pay.id] = sv.savedPaymentId; pay.id = sv.savedPaymentId; if (!morePending) applyToOpenForm(sv, visitKey); }
    });
    swipeOpenId = null;
    redrawList();
    showUndo(money(amount) + ' ' + method + ' saved', () => {
      // take the payment back out: on the phone now, and in the sheet right after the save goes through
      const cur = currentVisit(visitKey, v);
      cur.payments = withoutPayment(cur.payments, pay);
      finishVisit(cur); upsertLocal(cur);
      redrawList();
      enqueue({
        action: 'deletePayment', visitKey, label: 'Undoing payment ' + money(amount),
        payload: () => ({ paymentId: realId(pay.id) }),
        onOk: (sv, morePending) => { if (!morePending) applyToOpenForm(sv, visitKey); }
      });
    });
  }

  // the visit's fields as saveVisit wants them, with these services
  const visitPayload = (v, services) => ({
    id: realId(v.id), isNew: false, name: v.name, date: v.date || localToday(),
    services, products: [], amounts: {}, fixes: '', discount: 0, notes: v.notes || ''
  });

  /** Today: one tap sets the service and pays its full price (one request to Google for both). */
  function quickServiceAndPay(id, svc, method) {
    const v = findLocal(id);
    if (!v || v.services.length) return;
    const updated = finishVisit(Object.assign({}, v, { services: [svc], products: [], amounts: {}, fixes: '', discount: 0, payments: v.payments.slice() }), true);
    const amount = updated.balance;
    if (!(amount > 0)) return;
    const pay = { id: tempId('tmpP-'), method, amount, date: localToday() };
    updated.payments.push(pay);
    finishVisit(updated); rememberMethod(updated.name, method); upsertLocal(updated);
    const visitKey = updated.id;
    enqueue({
      action: 'saveVisit', visitKey, label: 'Saving ' + updated.name,
      payload: () => ({ visit: visitPayload(updated, [svc]) }),
      onOk: (sv, morePending) => { if (!morePending) applyToOpenForm(sv, visitKey); }
    });
    enqueue({
      action: 'savePayment', visitKey, label: 'Saving payment ' + money(amount),
      payload: () => ({ payment: { id: null, visitId: realId(visitKey), method, amount, date: pay.date } }),
      onOk: (sv, morePending) => { idMap[pay.id] = sv.savedPaymentId; pay.id = sv.savedPaymentId; if (!morePending) applyToOpenForm(sv, visitKey); }
    });
    swipeOpenId = null;
    redrawList();
    showUndo(svc + ' · ' + money(amount) + ' ' + method + ' saved', () => {
      // back to how it was: no payment, no service
      const cur = currentVisit(visitKey, updated);
      const restored = finishVisit(Object.assign({}, cur, { services: [], products: [], amounts: {}, fixes: '', discount: 0, payments: withoutPayment(cur.payments, pay) }), true);
      upsertLocal(restored);
      redrawList();
      enqueue({
        action: 'deletePayment', visitKey, label: 'Undoing payment ' + money(amount),
        payload: () => ({ paymentId: realId(pay.id) }),
        onOk: (sv, morePending) => { if (!morePending) applyToOpenForm(sv, visitKey); }
      });
      enqueue({
        action: 'saveVisit', visitKey, label: 'Undoing ' + svc,
        payload: () => ({ visit: visitPayload(restored, []) }),
        onOk: (sv, morePending) => { if (!morePending) applyToOpenForm(sv, visitKey); }
      });
    });
  }

  // ───────────── Settings (kept on this phone) ─────────────
  const SETTINGS_STORAGE = 'bbl.settings.v1';
  let settings = store.get(SETTINGS_STORAGE) || {};
  // services that can be paid with one tap: a fixed price above ₪0 (not Products, Fix, or typed amounts)
  const quickServiceChoices = () => ((data.ref && data.ref.prices) || [])
    .filter((p) => Number(p.price) > 0 && p.service !== 'Products' && p.service !== 'Fix').map((p) => p.service);
  const methodChoices = () => (data.ref && data.ref.methods) || [];
  function defaultMethods(...tests) {
    const ms = methodChoices(), out = [];
    tests.forEach((t) => { const m = ms.find((x) => !out.includes(x) && t(String(x).toLowerCase())); if (m) out.push(m); });
    return out;
  }
  function settingsDefaults(key) {
    if (key === 'todayServices') return quickServiceChoices().slice(0, 3);
    if (key === 'todayMethods') return defaultMethods((x) => x.includes('cash'), (x) => x.includes('bit') && x.includes('limor'), (x) => x.includes('paybox'));
    // Unpaid: the same three as before Settings existed
    return defaultMethods((x) => x.includes('bit') && x.includes('limor'), (x) => x.includes('paybox'), (x) => x.includes('bank') || x.includes('transfer'));
  }
  /** The chosen 3 (in the order picked), leaving out any that were renamed or removed in the sheet. */
  function settingsList(key) {
    const valid = key === 'todayServices' ? quickServiceChoices() : methodChoices();
    const list = Array.isArray(settings[key]) ? settings[key] : settingsDefaults(key);
    return list.filter((x) => valid.includes(x)).slice(0, 3);
  }

  function renderSettings() {
    const pick = (key, title, hint, choices, icons) => {
      const chosen = settingsList(key);
      return '<div class="section-title">' + esc(title) + '</div>' +
        '<div class="group set-group"><p class="set-hint">' + esc(hint) + ' <b class="set-count">' + chosen.length + ' of 3</b></p>' +
        '<div class="chips set-chips" data-key="' + key + '">' +
        choices.map((c) => {
          const n = chosen.indexOf(c);
          return '<button type="button" class="chip' + (n >= 0 ? ' on' : '') + '" data-v="' + esc(c) + '" aria-pressed="' + (n >= 0) + '">' +
            (n >= 0 ? '<i class="set-n">' + (n + 1) + '</i>' : '') + (icons ? methodIcon(c) : '') + '<span dir="auto">' + esc(c) + '</span>' +
            (key === 'todayServices' ? '<small>' + esc(money(priceOf(c))) + '</small>' : '') + '</button>';
        }).join('') + '</div></div>';
    };
    const pushState = !pushAvailable() ? 'Not set up' : pushOn() ? 'On' : 'Off';
    $view.innerHTML =
      '<div class="section-title">Notifications</div>' +
      '<div class="group set-group"><button type="button" class="set-row" id="pushToggle" role="switch" aria-checked="' + pushOn() + '"' + (pushAvailable() ? '' : ' disabled') + '>' +
      '<span><b>Notifications on this phone</b><small>' + (pushAvailable() ? 'Out of stock and receipt problems' : "Notifications aren't set up in the Google script") + '</small></span>' +
      '<span class="switch' + (pushOn() ? ' on' : '') + '" aria-hidden="true"><i></i></span><span class="sr-only">' + pushState + '</span></button></div>' +
      pick('todayServices', 'Today: swipe services', 'Swipe a client with no service yet to see these. Tap in the order you want them.', quickServiceChoices(), false) +
      pick('todayMethods', 'Today: swipe payment methods', 'Shown after you tap a service, or right away when the client already has one.', methodChoices(), true) +
      pick('unpaidMethods', 'Unpaid: swipe payment methods', 'Shown when you swipe a card on Unpaid.', methodChoices(), true) +
      '<p class="set-foot">Settings are saved on this phone.</p>';
    $view.querySelectorAll('.set-chips').forEach((box) => {
      const key = box.dataset.key;
      box.querySelectorAll('.chip').forEach((c) => {
        c.onclick = () => {
          const list = settingsList(key);
          const v = c.dataset.v, at = list.indexOf(v);
          if (at >= 0) list.splice(at, 1);
          else if (list.length >= 3) { toast('3 already chosen: tap one to remove it first', true); return; }
          else list.push(v);
          settings[key] = list; store.set(SETTINGS_STORAGE, settings);
          renderSettings();
        };
      });
    });
    const t = document.getElementById('pushToggle');
    if (t) t.onclick = async () => { await togglePush(); if (state.route === 'settings') renderSettings(); };
  }

  // "₪250 Limor's Bit saved · Undo" bar, gone after 5 seconds
  const $undo = document.createElement('div');
  $undo.className = 'undo-bar';
  $undo.setAttribute('role', 'status');
  $undo.innerHTML = '<span></span><button type="button">Undo</button>';
  document.body.appendChild($undo);
  let undoTimer = null;
  function hideUndo() { clearTimeout(undoTimer); $undo.classList.remove('show'); }
  function showUndo(text, onUndo) {
    $undo.querySelector('span').textContent = text;
    $undo.classList.add('show');
    $undo.querySelector('button').onclick = () => { clearTimeout(undoTimer); $undo.classList.remove('show'); onUndo(); };
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => $undo.classList.remove('show'), 5000);
  }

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

  // Today's totals box: open (today, week, month) or folded to today only — remembered on this phone
  let totalsOpen = store.get('bbl.totalsOpen') !== false;

  // the eye in the top bar hides the totals (all three) when showing the app to someone — remembered too
  const $eye = document.getElementById('eyeBtn');
  function applyHideTotals(on) {
    document.body.classList.toggle('hide-totals', on);
    $eye.setAttribute('aria-pressed', on);
    $eye.setAttribute('aria-label', on ? 'Show totals' : 'Hide totals');
  }
  applyHideTotals(store.get('bbl.hideTotals') === true);
  $eye.onclick = () => { const on = !document.body.classList.contains('hide-totals'); store.set('bbl.hideTotals', on); applyHideTotals(on); };

  // the top bar names the screen you're on (the BL mark stays as the brand)
  const SCREENS = { today: 'Today', unpaid: 'Unpaid', prices: 'Prices', report: 'Report', settings: 'Settings', clients: 'Clients' };
  function setScreenTitle(under) {
    const name = under.split('/')[0], day = name === 'day' ? under.slice(4) : '';
    document.getElementById('screenTitle').textContent = day ? dayTitle(day) : SCREENS[name] || 'Beauty by Limor';
    document.getElementById('screenSub').textContent = name === 'today'
      ? new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
      : day ? new Date(day + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
    $eye.hidden = !['today', 'day', 'clients'].includes(name); // only screens with totals
    setTopbarHeight();
  }

  // ───────────── Report tab: one month at a glance (read only, fetched from Google) ─────────────
  // Kept on the phone per month, so a month already seen opens instantly and refreshes behind it.
  const REPORT_STORAGE = 'bbl.reports.v1';
  const REPORT_FRESH_MS = 60 * 1000;
  let reports = store.get(REPORT_STORAGE) || {};
  const reportLoading = {};
  const monthLabel = (m) => new Date(m + '-01T12:00:00').toLocaleString('en-GB', { month: 'long', year: 'numeric' });
  const shiftMonth = (m, n) => { const d = new Date(+m.slice(0, 4), +m.slice(5, 7) - 1 + n, 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
  const pct = (part, whole) => whole ? Math.round(part / whole * 100) + '%' : '';

  function renderReport(param) {
    const thisMonth = localToday().slice(0, 7);
    const month = /^\d{4}-\d{2}$/.test(param || '') && param <= thisMonth ? param : thisMonth;
    const cached = reports[month];
    if (cached) drawReport(cached.data); else $view.innerHTML = reportNav(month) + skeleton(5);
    bindReportNav(month);
    if (!cached || cached.change !== sheetChange() || Date.now() - cached.at > REPORT_FRESH_MS) loadReport(month, !cached);
    else if (monthStale(month)) loadMonth(month);
  }
  const onReport = (month) => state.route === 'report' && currentReportMonth() === month;

  function loadReport(month, showErrors) {
    if (reportLoading[month]) return;
    reportLoading[month] = true;
    const again = () => setTimeout(() => { if (onReport(month)) loadReport(month, showErrors); }, 1000);
    if (saving()) { delete reportLoading[month]; again(); return; } // wait for the save, so the report includes it
    const gen = editGen, change = sheetChange();
    api('report', { month })
      .then((r) => {
        if (gen !== editGen) { again(); return; } // from before a save made meanwhile
        reports[month] = { at: Date.now(), change, data: r };
        // keep the 12 most recently opened months on the phone
        const keep = Object.keys(reports).sort((a, b) => reports[b].at - reports[a].at).slice(0, 12);
        Object.keys(reports).forEach((k) => { if (!keep.includes(k)) delete reports[k]; });
        store.set(REPORT_STORAGE, reports);
        if (onReport(month)) {
          drawReport(r); bindReportNav(month);
          if (monthStale(month)) loadMonth(month); // the clients behind each line, ready before a tap
        }
      })
      .catch((e) => {
        if (!showErrors || !onReport(month)) return;
        $view.innerHTML = reportNav(month) + '<div class="empty">' + esc(e.message) + '<br><br><button class="btn small" id="repRetry">Try again</button></div>';
        bindReportNav(month);
        document.getElementById('repRetry').onclick = () => renderReport(month);
      })
      .finally(() => { delete reportLoading[month]; });
  }

  function currentReportMonth() {
    const m = (location.hash.split('/')[1] || '').split('?')[0];
    const thisMonth = localToday().slice(0, 7);
    return /^\d{4}-\d{2}$/.test(m) && m <= thisMonth ? m : thisMonth;
  }

  function reportNav(month) {
    const isCurrent = month === localToday().slice(0, 7);
    const chev = (d) => '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + d + '"/></svg>';
    return '<div class="rep-nav">' +
      '<button type="button" class="icon-btn" id="repPrev" aria-label="Previous month">' + chev('M15 18l-6-6 6-6') + '</button>' +
      '<div class="rep-month">' + esc(monthLabel(month)) + (isCurrent ? '<small>so far</small>' : '') + '</div>' +
      '<button type="button" class="icon-btn" id="repNext" aria-label="Next month"' + (isCurrent ? ' disabled' : '') + '>' + chev('M9 18l6-6-6-6') + '</button></div>';
  }

  function bindReportNav(month) {
    const prev = document.getElementById('repPrev'), next = document.getElementById('repNext');
    if (prev) prev.onclick = () => { location.hash = '#report/' + shiftMonth(month, -1); };
    if (next) next.onclick = () => {
      const n = shiftMonth(month, 1);
      location.hash = n >= localToday().slice(0, 7) ? '#report' : '#report/' + n;
    };
  }

  // ── the clients behind a line of "How it was paid" or "By service" ──
  const monthLoading = {};
  let monthError = '';
  const monthStale = (month) => !monthVisits[month] || monthVisits[month].change < sheetChange();
  async function loadMonth(month) {
    if (monthLoading[month]) return;
    monthLoading[month] = true;
    monthError = '';
    const gen = editGen;
    let again = false;
    try {
      const r = await api('days', { from: month + '-01', to: shiftDay(shiftMonth(month, 1) + '-01', -1) });
      if (gen !== editGen || saving()) again = true; // from before a save made meanwhile
      else {
        monthVisits[month] = { change: r.change, visits: [].concat(...Object.keys(r.days).sort().map((d) => r.days[d])) };
        // the totals on the page are older than these visits: get them again
        const rep = reports[month];
        if (rep && Math.abs(rep.data.total - monthVisits[month].visits.reduce((t, v) => t + v.cost, 0)) > 0.01) loadReport(month);
      }
    } catch (e) { monthError = oldScript(e); } finally { delete monthLoading[month]; }
    if (again) setTimeout(() => { if (onReport(month)) loadMonth(month); }, 1500);
    else if (state.monthLoaded) state.monthLoaded();
  }

  /**
   * What one visit adds to one line of the report: { amount, what } or null when it isn't part of it.
   * Keep in sync with monthlyReport_ in Code.gs, so the clients add up to the line that was tapped.
   */
  function reportShare(v, kind, name) {
    const priceOf = {}, prodPrice = {};
    data.ref.prices.forEach((p) => { priceOf[p.service] = Number(p.price) || 0; });
    data.ref.products.forEach((p) => { prodPrice[p.name] = Number(p.price) || 0; });
    const paid = v.payments.reduce((t, p) => t + (Number(p.amount) || 0), 0);
    const noEntry = v.status === 'Paid' && !v.payments.length;
    const serviceAmount = (s) => s === 'Fix' ? (Number(v.fixes) || 0) * (priceOf.Fix || 0)
      : isAmountService(s) ? Number((v.amounts || {})[s]) || 0 : priceOf[s];
    const productsAmount = () => v.products.reduce((t, n) => t + (prodPrice[n] || 0), 0);
    const discount = v.services.length ? Number(v.discount) || 0 : 0;
    const services = v.services.filter((s) => s !== 'Products' || !v.products.length).concat(v.products).join(', ');
    if (kind === 'paid') {
      const list = v.payments.filter((p) => (p.method || 'Other') === name);
      if (!list.length) return null;
      const later = [...new Set(list.map((p) => p.date).filter((d) => d && d !== v.date))];
      return { amount: list.reduce((t, p) => t + (Number(p.amount) || 0), 0), what: services, note: later.length ? 'paid ' + later.map(dateLabel).join(', ') : '' };
    }
    if (kind === 'unrecorded') return noEntry && v.cost ? { amount: v.cost, what: services } : null;
    if (kind === 'owed') return !noEntry && v.cost - paid > 0 ? { amount: v.cost - paid, what: services, note: paid ? money(paid) + ' already paid' : '' } : null;
    if (kind === 'service') return v.services.includes(name) && priceOf[name] !== undefined ? { amount: serviceAmount(name), what: name === 'Fix' ? (Number(v.fixes) || 0) + (Number(v.fixes) === 1 ? ' fix' : ' fixes') : '' } : null;
    if (kind === 'products') return v.products.length ? { amount: productsAmount(), what: v.products.join(', ') } : null;
    if (kind === 'discounts') return discount ? { amount: -discount, what: services } : null;
    if (kind === 'changes') {
      const today = v.services.filter((s) => s !== 'Products' && priceOf[s] !== undefined).reduce((t, s) => t + serviceAmount(s), 0) - discount + productsAmount();
      return Math.abs(v.cost - today) > 0.005 ? { amount: v.cost - today, what: services, note: 'charged ' + money(v.cost) + ', now ' + money(today) } : null;
    }
    return null;
  }
  const REPORT_LINES = { unrecorded: 'Not recorded', owed: 'Still owed', products: 'Products', discounts: 'Discounts', changes: 'Price changes' };
  const reportHash = (month, kind, name, client) => '#report/' + [month, kind, name || '-'].concat(client ? [client] : []).map(encodeURIComponent).join('/');

  let lineScroll = { at: '', top: 0 }; // the list stays where it was after looking at one of its clients
  /** The clients of one line, one row each, most money first. A tap opens the client's page. */
  function showReportLine(month, kind, name) {
    const title = REPORT_LINES[kind] || name, here = reportHash(month, kind, name);
    const wrap = document.createElement('div');
    wrap.className = 'backdrop';
    wrap.innerHTML = '<div class="sheet client-page rep-clients" role="dialog" aria-modal="true" aria-label="' + esc(title) + '"></div>';
    const box = wrap.firstChild;
    wrap.addEventListener('click', (e) => { if (e.target === wrap || e.target.closest('.close-btn')) location.hash = '#report/' + month; });
    const draw = () => {
      if (!wrap.isConnected) return;
      const m = monthVisits[month], clients = {};
      let total = 0, visits = 0;
      (m ? m.visits : []).forEach((v) => {
        const x = reportShare(v, kind, name);
        if (!x) return;
        const key = methodKey(v.name), c = clients[key] = clients[key] || { name: '', amount: 0, visits: [] };
        c.name = v.name.trim(); c.amount += x.amount; c.visits.push(Object.assign({ date: v.date }, x));
        total += x.amount; visits++;
      });
      const list = Object.values(clients).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount) || (a.name < b.name ? -1 : 1));
      const round = (n) => Math.round(n * 100) / 100;
      const visitLine = (x) => '<small dir="auto">' + esc([dateLabel(x.date), x.what, x.note].filter(Boolean).join(' · ')) + '</small>';
      const top = box.scrollTop;
      box.innerHTML =
        '<div class="cl-head"><div><h2><bdi>' + esc(title) + '</bdi></h2><p>' + esc(monthLabel(month)) +
        (m ? ' · ' + esc(plural(list.length, 'client')) + (visits > list.length ? ' · ' + esc(plural(visits, 'visit')) : '') : '') + '</p></div>' +
        (m ? '<b class="rep-clients-total">' + money(round(total)) + '</b>' : '') +
        '<button type="button" class="close-btn" aria-label="Close"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>' +
        (m
          ? list.length
            ? '<div class="group cl-visits">' + list.map((c) => '<button type="button" class="rep-client" data-client="' + esc(c.name) + '">' +
                '<span class="cl-what"><b><bdi>' + esc(c.name) + '</bdi></b>' + c.visits.map(visitLine).join('') + '</span>' +
                '<span class="cl-amt' + (kind === 'owed' ? ' owes' : '') + '">' + money(round(c.amount)) + '</span>' + REP_GO + '</button>').join('') + '</div>'
            : '<div class="empty">No clients here any more.</div>'
          : monthError ? '<div class="empty">' + esc(monthError) + '<br><br><button type="button" class="btn small" id="lineRetry">Try again</button></div>' : skeleton(4));
      box.scrollTop = top;
      box.querySelectorAll('[data-client]').forEach((b) => {
        b.onclick = () => { lineScroll = { at: here, top: box.scrollTop }; location.hash = reportHash(month, kind, name, b.dataset.client); };
      });
      const retry = box.querySelector('#lineRetry');
      if (retry) retry.onclick = () => { loadMonth(month); draw(); };
    };
    $modalRoot.appendChild(wrap);
    state.monthLoaded = draw;
    if (monthStale(month)) loadMonth(month);
    draw();
    if (lineScroll.at === here) box.scrollTop = lineScroll.top;
    lineScroll = { at: '', top: 0 };
  }
  const REP_GO = '<svg class="rep-go" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>';

  function drawReport(r) {
    // open = [kind, name]: a tap shows the clients behind this line
    const line = (name, amount, extra, cls, open) =>
      '<' + (open ? 'button type="button" data-line="' + esc(reportHash(r.month, open[0], open[1])) + '"' : 'div') + ' class="rep-line' + (cls ? ' ' + cls : '') + '"><span class="rep-name">' + name + '</span>' +
      (extra ? '<span class="rep-extra">' + extra + '</span>' : '') +
      '<span class="rep-amt">' + money(amount) + '</span>' + (open ? REP_GO + '</button>' : '</div>');
    const prevName = monthName(r.prev.month + '-01');
    let compare = '';
    if (r.prev.total) {
      if (r.isCurrent) compare = prevName + ' in total: ' + money(r.prev.total);
      else {
        const ch = Math.round((r.total - r.prev.total) / r.prev.total * 100);
        compare = '<span class="' + (ch >= 0 ? 'up' : 'down') + '">' + (ch >= 0 ? '▲ ' : '▼ ') + Math.abs(ch) + '%</span> vs ' + prevName + ' (' + money(r.prev.total) + ')';
      }
    }
    if (!r.count) {
      $view.innerHTML = reportNav(r.month) + '<div class="empty">No visits in ' + esc(monthLabel(r.month)) + '.</div>';
      return;
    }
    const stats = [
      plural(r.count, 'visit'),
      money(r.average) + ' average',
      plural(r.clients, 'client') + (r.newClients ? ' (' + r.newClients + ' new)' : ''),
      plural(r.daysWorked, 'day') + ' worked'
    ];
    let html = reportNav(r.month) +
      '<div class="summary rep-hero"><div class="label">Takings</div>' +
      '<div class="value">' + money(r.total) + '</div>' +
      (compare ? '<div class="rep-cmp">' + compare + '</div>' : '') +
      '<div class="rep-stats">' + stats.map((s) => '<span>' + esc(s) + '</span>').join('') + '</div>' +
      (r.bestDay ? '<div class="rep-best">Best day: ' + esc(shortDate(r.bestDay.date)) + ', ' + money(r.bestDay.amount) + ' from ' + plural(r.bestDay.count, 'client') + '</div>' : '') +
      '</div>';

    html += '<div class="section-title">How it was paid</div><div class="group rep-group">' +
      r.byMethod.map((m) => line(esc(m.name) + (m.note ? '<small>' + esc(m.note) + '</small>' : ''), m.amount, pct(m.amount, r.total), m.owed ? 'owed' : '', m.owed ? ['owed'] : m.note ? ['unrecorded'] : ['paid', m.name])).join('') +
      '</div>';

    html += '<div class="section-title">By service</div><div class="group rep-group">' +
      r.byService.map((s) => line(esc(s.name), s.amount, '×' + s.count, '', ['service', s.name])).join('') +
      (r.products.count ? line('Products', r.products.total, '×' + r.products.count, '', ['products']) : '') +
      (r.discount ? line('Discounts', -r.discount, '', 'minus', ['discounts']) : '') +
      (Math.abs(r.adjustment) >= 1 ? line('Price changes<small>Charged at older prices than today\'s</small>', r.adjustment, '', 'minus', ['changes']) : '') +
      '</div>';

    if (r.products.count) {
      html += '<div class="section-title">Products</div><div class="group rep-group">' +
        r.products.list.map((p) => line(esc(p.name) + (p.english ? '<small>' + esc(p.english) + '</small>' : ''), p.amount,
          '×' + p.count + '<small>' + money(p.profit) + ' profit</small>')).join('') +
        line('<b>Profit on products</b>', r.products.profit, pct(r.products.profit, r.products.total) + ' of sales', 'total') +
        '</div>';
    }

    if (r.topClients.length) {
      html += '<div class="section-title">Top clients</div><div class="group rep-group">' +
        r.topClients.map((c) => line(esc(c.name) + (c.isNew ? ' <span class="rep-new">New</span>' : ''), c.amount, plural(c.count, 'visit'))).join('') +
        '</div>';
    }

    html += '<p class="hint">Tap a line in "How it was paid" or "By service" to see its clients. Each visit counts in the month of its date. "How it was paid" includes payments made later for this month\'s visits. Services and products are split using today\'s prices.</p>';
    $view.innerHTML = html;
    $view.querySelectorAll('[data-line]').forEach((b) => { b.onclick = () => { location.hash = b.dataset.line; }; });
  }

  // Prices tab: a sliding Services | Products switch at the top
  let pricesSeg = store.get('bbl.pricesSeg') === 'products' ? 'products' : 'services';
  const stockPending = {};   // product name → taps not sent yet (sent together after a short pause)
  let prodQuery = '';
  let prodSearchOpen = false; // the search field is folded into a magnifier until tapped
  let prodSort = store.get('bbl.prodSort') || { key: 'name', dir: 1 };
  let stockTimer = null;

  function renderPrices() {
    const products = data.ref.products || [];
    $view.innerHTML =
      '<div class="seg sticky-seg" role="tablist">' +
      '<span class="seg-pill"></span>' +
      '<button type="button" role="tab" data-seg="services">Services</button>' +
      '<button type="button" role="tab" data-seg="products">Products</button></div>' +
      '<div class="seg-pages"><div class="seg-track">' +
      // services page (unchanged)
      '<div class="seg-page" data-page="services">' +
      '<div class="group">' +
      data.ref.prices.map((p) =>
        '<button class="pay-item" data-service="' + esc(p.service) + '"><span class="m">' + esc(p.service) + '</span><span>' + money(p.price) + '</span></button>'
      ).join('') +
      '</div>' +
      '<button class="btn secondary" id="addPrice">+ Add service</button>' +
      '<p class="hint">A price of 0 means there is no fixed price (for example Products or Tip).</p></div>' +
      // products page: search + sort, then the list (drawn by drawProducts below)
      '<div class="seg-page" data-page="products">' +
      (products.length
        ? '<div class="prod-tools" id="prodTools"></div>' +
          '<div class="prod-cards" id="prodList"></div>' +
          '<p class="hint">Tap a product to see and edit it. Codes can only be changed in the sheet.</p>'
        : '<div class="empty">No products in the sheet yet.</div>') +
      '</div>' +
      '</div></div></div>';

    const seg = $view.querySelector('.seg'), pages = $view.querySelector('.seg-pages'), track = $view.querySelector('.seg-track');
    function show(which, animate) {
      pricesSeg = which; store.set('bbl.pricesSeg', which);
      seg.classList.toggle('right', which === 'products');
      seg.querySelectorAll('[data-seg]').forEach((b) => { b.classList.toggle('on', b.dataset.seg === which); b.setAttribute('aria-selected', b.dataset.seg === which); });
      track.classList.toggle('no-anim', !animate);
      track.style.transform = which === 'products' ? 'translateX(-50%)' : 'none';
      const page = track.querySelector('[data-page="' + which + '"]');
      pages.style.height = page.offsetHeight + 'px';
      track.querySelectorAll('.seg-page').forEach((pg) => { pg.inert = pg !== page; });
    }
    seg.querySelectorAll('[data-seg]').forEach((b) => { b.onclick = () => { if (b.dataset.seg !== pricesSeg) show(b.dataset.seg, true); }; });
    show(pricesSeg, false);

    // swipe left / right between the two pages
    let sx = null, sy = 0;
    pages.addEventListener('pointerdown', (e) => { sx = e.clientX; sy = e.clientY; });
    pages.addEventListener('pointerup', (e) => {
      if (sx === null) return;
      const dx = e.clientX - sx, dy = e.clientY - sy; sx = null;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) show(dx < 0 ? 'products' : 'services', true);
    });

    $view.querySelectorAll('[data-service]').forEach((b) => {
      b.onclick = () => editPrice(data.ref.prices.find((p) => p.service === b.dataset.service));
    });
    document.getElementById('addPrice').onclick = () => editPrice(null);

    if (!products.length) return;
    const $list = document.getElementById('prodList'), $tools = document.getElementById('prodTools');
    const fitPages = () => { if (pricesSeg === 'products') pages.style.height = track.querySelector('[data-page="products"]').offsetHeight + 'px'; };
    const SVG = (d, w) => '<svg viewBox="0 0 24 24" width="' + (w || 18) + '" height="' + (w || 18) + '" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
    const MAG = '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>';
    const SORT_KEYS = [['name', 'Name'], ['price', 'Price'], ['quantity', 'Quantity']];
    if (prodQuery) prodSearchOpen = true; // a search still typed in stays open

    // the row above the list: a magnifier + the sort pill, or (after tapping the magnifier) the search field
    function drawTools() {
      if (prodSearchOpen) {
        $tools.innerHTML =
          '<div class="prod-search">' + SVG(MAG) +
          '<input type="search" id="prodSearch" dir="auto" placeholder="Search name or code" autocomplete="off" value="' + esc(prodQuery) + '">' +
          '<button type="button" id="prodClose" aria-label="Close search">' + SVG('<path d="M6 6l12 12M18 6L6 18"/>', 15) + '</button></div>';
        const $q = document.getElementById('prodSearch');
        $q.oninput = () => { prodQuery = $q.value; drawList(); };
        document.getElementById('prodClose').onclick = () => { prodQuery = ''; prodSearchOpen = false; drawTools(); drawList(); };
      } else {
        const asc = prodSort.dir > 0;
        const label = (SORT_KEYS.find(([k]) => k === prodSort.key) || SORT_KEYS[0])[1];
        $tools.innerHTML =
          '<div class="prod-bar">' +
          '<button type="button" class="prod-mag" id="prodOpen" aria-label="Search products">' + SVG(MAG, 20) + '</button>' +
          '<div class="prod-sort">' +
          '<button type="button" class="sort-dir" id="sortDir" aria-label="' + (asc ? 'Ascending, tap for descending' : 'Descending, tap for ascending') + '">' +
          SVG(asc ? '<path d="M12 19V5M6 11l6-6 6 6"/>' : '<path d="M12 5v14M6 13l6 6 6-6"/>', 20) + '</button>' +
          '<label class="sort-key"><span class="sort-lbl">Sort by:</span><b>' + label + '</b>' + SVG('<path d="M6 9l6 6 6-6"/>', 14) +
          '<select id="sortKey" aria-label="Sort by">' +
          SORT_KEYS.map(([k, l]) => '<option value="' + k + '"' + (prodSort.key === k ? ' selected' : '') + '>' + l + '</option>').join('') +
          '</select></label></div></div>';
        document.getElementById('prodOpen').onclick = () => {
          prodSearchOpen = true; drawTools();
          const $q = document.getElementById('prodSearch'); if ($q) $q.focus();
        };
        // the arrow flips the order and turns to show it
        document.getElementById('sortDir').onclick = () => {
          prodSort = { key: prodSort.key, dir: -prodSort.dir };
          store.set('bbl.prodSort', prodSort); drawTools(); drawList();
        };
        // a new column starts the usual way: names A→Z, prices and quantities highest first
        document.getElementById('sortKey').onchange = (e) => {
          const k = e.target.value;
          prodSort = { key: k, dir: k === 'name' ? 1 : -1 };
          store.set('bbl.prodSort', prodSort); drawTools(); drawList();
        };
      }
      fitPages();
    }

    function drawList() {
      const q = prodQuery.trim().toLowerCase();
      const list = products.filter((p) => !q ||
        p.name.toLowerCase().includes(q) || (p.english || '').toLowerCase().includes(q) || String(p.code || '').toLowerCase().includes(q));
      const k = prodSort.key, d = prodSort.dir;
      list.sort((x, y) => (k === 'name' ? x.name.localeCompare(y.name, 'he') : (x[k] || 0) - (y[k] || 0) || x.name.localeCompare(y.name, 'he')) * d);
      // each card, left to right: + over −, quantity, price, Hebrew name with the English name under it
      $list.innerHTML = list.length ? list.map((p) =>
        '<div class="prod-row" role="button" tabindex="0" data-name="' + esc(p.name) + '">' +
        '<span class="stepper">' +
        '<button type="button" class="step" data-d="1" aria-label="One more">' + SVG('<path d="M12 5v14M5 12h14"/>', 14) + '</button>' +
        '<button type="button" class="step' + (p.quantity <= 0 ? ' off' : '') + '" data-d="-1" aria-label="One less">' + SVG('<path d="M5 12h14"/>', 14) + '</button></span>' +
        '<b class="prod-qty' + (p.quantity <= 0 ? ' out' : '') + '">' + p.quantity + '</b>' +
        '<span class="prod-sep"></span><span class="prod-price">' + money(p.price) + '</span><span class="prod-sep"></span>' +
        '<span class="prod-name"><bdi dir="rtl">' + esc(p.name) + '</bdi>' + (p.english ? '<small dir="ltr">' + esc(p.english) + '</small>' : '') + '</span></div>'
      ).join('') : '<div class="prod-none">No product matches “' + esc(prodQuery.trim()) + '”</div>';
      $list.querySelectorAll('.prod-row[data-name]').forEach((row) => {
        const p = products.find((x) => x.name === row.dataset.name);
        row.onclick = (e) => { if (!e.target.closest('.stepper')) editProduct(p); };
        row.onkeydown = (e) => { if (e.key === 'Enter' && e.target === row) editProduct(p); };
        row.querySelectorAll('.step').forEach((b) => { b.onclick = () => stepStock(p, Number(b.dataset.d), row.querySelector('.prod-qty')); });
      });
      fitPages();
    }
    drawTools();
    drawList();
  }

  function stepStock(p, d, q) {
    if (d < 0 && p.quantity <= 0) return;
    p.quantity += d;
    q.textContent = p.quantity; q.classList.toggle('out', p.quantity <= 0);
    q.classList.remove('bump'); void q.offsetWidth; q.classList.add('bump');
    const minus = q.closest('.prod-row') && q.closest('.prod-row').querySelector('.step[data-d="-1"]');
    if (minus) minus.classList.toggle('off', p.quantity <= 0);
    persist();
    stockPending[p.name] = (stockPending[p.name] || 0) + d;
    clearTimeout(stockTimer);
    stockTimer = setTimeout(flushStock, 700); // quick taps are sent as one change
  }

  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100; // 40.2542… → 40.25

  // Product popup: everything about one product, editable except the code
  function editProduct(p) {
    const num = (id, label, val, mode) => '<div class="field"><label for="' + id + '">' + label + '</label><input type="number" step="0.01" inputmode="' + (mode || 'decimal') + '" id="' + id + '" value="' + (val === undefined || val === null ? '' : val) + '"></div>';
    const qtyWas = p.quantity;
    openSheet(
      '<h2 dir="auto">' + esc(p.name) + '</h2>' +
      '<div class="prod-code-line">Code <b>' + (p.code && p.code !== '0' ? esc(p.code) : '—') + '</b><span>· change it in the sheet</span></div>' +
      '<div class="group">' +
      '<div class="field"><label for="ePHe">Name (Hebrew)</label><input type="text" id="ePHe" dir="rtl" value="' + esc(p.name) + '"></div>' +
      '<div class="field"><label for="ePEn">Name (English)</label><input type="text" id="ePEn" dir="ltr" value="' + esc(p.english || '') + '"></div>' +
      '<div class="two">' + num('ePPrice', 'Selling price (₪)', r2(p.price)) + num('ePCost', 'Cost (₪)', r2(p.cost)) + '</div>' +
      '<div class="field"><span class="flabel">Quantity</span><div class="stepper big">' +
      '<button type="button" class="step" id="ePMinus" aria-label="One less">−</button>' +
      '<input type="number" inputmode="numeric" id="ePQty" value="' + p.quantity + '">' +
      '<button type="button" class="step" id="ePPlus" aria-label="One more">+</button></div></div>' +
      '</div>' +
      '<p class="hint" id="ePRenameHint" hidden>Visits that used the old Hebrew name will be updated to the new one.</p>' +
      '<div class="stack"><button class="btn" id="ePSave">Save</button><button class="btn secondary" id="ePCancel">Cancel</button></div>',
      (el, close) => {
        const $he = el.querySelector('#ePHe'), $qty = el.querySelector('#ePQty');
        $he.oninput = () => { el.querySelector('#ePRenameHint').hidden = $he.value.trim() === p.name; };
        el.querySelector('#ePMinus').onclick = () => { $qty.value = Math.max(0, (Number($qty.value) || 0) - 1); };
        el.querySelector('#ePPlus').onclick = () => { $qty.value = (Number($qty.value) || 0) + 1; };
        el.querySelector('#ePCancel').onclick = close;
        el.querySelector('#ePSave').onclick = () => {
          const he = $he.value.trim(), en = el.querySelector('#ePEn').value.trim();
          const price = r2(Number(el.querySelector('#ePPrice').value) || 0), cost = r2(Number(el.querySelector('#ePCost').value) || 0);
          const quantity = Math.max(0, Math.round(Number($qty.value) || 0));
          if (!he) { toast('The Hebrew name is required', true); $he.focus(); return; }
          if (he !== p.name && (data.ref.products || []).some((x) => x !== p && x.name === he)) { toast('Another product already has this name', true); return; }
          if (stockWaiting()) flushStock(); // send any − / + taps first
          const oldName = p.name;
          Object.assign(p, { name: he, english: en, price, cost, quantity });
          if (he !== oldName) {
            // visits on this phone show the new name straight away (the sheet does the same)
            [data.today, data.unpaid].forEach((d) => (d && d.visits || []).forEach((v) => { v.products = (v.products || []).map((x) => x === oldName ? he : x); }));
          }
          persist(); close(); renderPrices();
          enqueue({
            action: 'saveProduct', label: 'Saving ' + he,
            payload: () => ({ name: oldName, he, en, price, cost, quantity, quantityWas: qtyWas }),
            onOk: (r) => {
              if (!r || typeof r.quantity !== 'number') return;
              const x = (data.ref.products || []).find((y) => y.name === r.name);
              // the sheet's cost (its formula may have recalculated from a new selling price)
              if (x && typeof r.cost === 'number' && x.cost !== r.cost) { x.cost = r.cost; persist(); }
              if (stockPending[r.name]) return;
              if (x && x.quantity !== r.quantity) { x.quantity = r.quantity; persist(); if (state.route === 'prices' && !$modalRoot.children.length) renderPrices(); }
            }
          });
        };
      }
    );
  }

  function flushStock() {
    clearTimeout(stockTimer); stockTimer = null;
    Object.keys(stockPending).forEach((name) => {
      const delta = stockPending[name]; delete stockPending[name];
      if (!delta) return;
      enqueue({
        action: 'adjustStock', label: 'Updating stock',
        payload: () => ({ name, delta }),
        onOk: (r) => {
          // take the sheet's number unless more taps for this product are still on the way
          if (stockPending[name] || queue.some((q) => q.action === 'adjustStock' && q.stockName === name)) return;
          const p = (data.ref.products || []).find((x) => x.name === name);
          if (!p || !r || typeof r.quantity !== 'number' || p.quantity === r.quantity) return;
          p.quantity = r.quantity; persist();
          if (state.route === 'prices' && !$modalRoot.children.length) renderPrices();
        },
        stockName: name
      });
    });
  }
  function stockWaiting() { return stockTimer !== null; }

  function editPrice(p) {
    openSheet(
      '<h2>' + (p ? 'Edit service' : 'New service') + '</h2>' +
      '<div class="group"><div class="field"><label>Service</label><input type="text" id="pName" value="' + esc(p ? p.service : '') + '"></div>' +
      '<div class="field"><label>Price (₪)</label><input type="number" inputmode="decimal" id="pPrice" value="' + (p ? p.price : '') + '"></div></div>' +
      (p ? '<p class="hint">Renaming a service does not change visits that already used the old name.</p>' : '') +
      '<div class="stack"><button class="btn" id="pSave">Save</button>' +
      (p ? '<button class="btn danger" id="pDelete">Delete service</button>' : '') +
      '<button class="btn secondary" id="pCancel">Cancel</button></div>',
      (el, close) => {
        el.querySelector('#pCancel').onclick = close;
        el.querySelector('#pSave').onclick = () => {
          const service = el.querySelector('#pName').value.trim();
          const price = Number(el.querySelector('#pPrice').value) || 0;
          if (!service) { toast('Service name is required', true); return; }
          if ((!p || p.service !== service) && data.ref.prices.some((x) => x.service === service)) { toast('A service with this name already exists', true); return; }
          const original = p ? p.originalService || null : null;
          if (p) { p.service = service; p.price = price; delete p.originalService; } else data.ref.prices.push({ service, price });
          persist(); close(); renderPrices();
          enqueue({ action: 'savePrice', label: 'Saving price: ' + service, payload: () => ({ price: { service, price }, originalService: original }) });
        };
        if (p) {
          p.originalService = p.service;
          el.querySelector('#pDelete').onclick = async () => {
            if (!(await confirmSheet('Delete "' + p.service + '"?', 'It will no longer be available for new visits.', 'Delete', true))) return;
            data.ref.prices = data.ref.prices.filter((x) => x !== p);
            persist(); close(); renderPrices();
            enqueue({ action: 'deletePrice', label: 'Deleting ' + p.originalService, payload: () => ({ service: p.originalService }) });
          };
        }
      }
    );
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

  // ───────────── visit form ─────────────
  function blankVisit() {
    return {
      id: tempId('tmp-'), isNew: true, name: '', date: localToday(), cost: 0, costBlank: true,
      services: [], products: [], amounts: {}, discount: 0, fixes: 1, notes: '',
      paid: false, payments: [], totalPaid: 0, balance: 0, status: 'Unpaid'
    };
  }

  function renderVisit(id, from) {
    showSheet(from);
    if (!id) { drawVisitForm(blankVisit(), 'today'); return; }
    const local = findLocal(realId(id));
    if (local) { drawVisitForm(JSON.parse(JSON.stringify(local)), from); return; }
    // not in the local lists (e.g. an old link): load it
    $sheetBody.innerHTML = skeleton(3);
    api('visit', { id: realId(id) })
      .then((v) => { if (state.route === 'visit') drawVisitForm(v, from); })
      .catch((e) => { $sheetBody.innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; });
  }

  function drawVisitForm(visit, from, startMode) {
    const backTo = from || 'today';
    const draft = {
      name: visit.name, date: visit.date,
      services: visit.services.slice(), products: visit.products.slice(),
      // kept as text, the same as the boxes show it (so an untouched visit doesn't look edited)
      amounts: Object.fromEntries(Object.entries(visit.amounts || {}).map(([k, n]) => [k, n ? String(n) : ''])), fixes: visit.fixes === '' ? 1 : visit.fixes,
      discount: visit.discount, notes: visit.notes
    };
    const isNew = !!visit.isNew;
    // from Unpaid the popup opens on "Add payment"; "Edit services" switches to the full form
    // (a visit with no service or price yet opens on the services instead)
    let mode = startMode || (backTo === 'unpaid' && !isNew && !needsPrice(visit) ? 'pay' : 'edit');
    // the list this visit was opened from, for swiping to the previous / next client
    const siblings = (backTo === 'unpaid' ? (data.unpaid && data.unpaid.visits)
      : backTo.indexOf('day/') === 0 ? dayVisits[backTo.slice(4)]
      : /^(clients|report)/.test(backTo) ? [] : (data.today && data.today.visits)) || [];
    const sibIndex = isNew ? -1 : siblings.findIndex((v) => realId(v.id) === realId(visit.id));
    const prevVisit = sibIndex > 0 ? siblings[sibIndex - 1] : null;
    const nextVisit = sibIndex >= 0 && sibIndex < siblings.length - 1 ? siblings[sibIndex + 1] : null;
    const services = data.ref.prices.map((p) => p.service);
    draft.services.forEach((s) => { if (!services.includes(s)) services.push(s); });

    const SERVICES_HTML =
      '<div class="group">' +
      '<div class="field"><span class="flabel">Services</span><div class="chips" id="fServices">' +
      services.map((s) => '<button type="button" class="chip' + (draft.services.includes(s) ? ' on' : '') + '" data-v="' + esc(s) + '">' + esc(s) + '</button>').join('') +
      '</div></div>' +
      '<div class="field" id="wProducts"><button type="button" class="fold-head" id="prodFold" aria-controls="fProducts"><span class="flabel">Products</span><span class="fold-sum" id="prodSum"></span>' +
      '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>' +
      '<input class="input" id="fProdSearch" placeholder="Search products…" dir="auto" style="margin-bottom:8px"><div class="chips" id="fProducts"></div></div>' +
      '<div id="wAmounts"></div>' +
      '<div class="field" id="wFixes"><label for="fFixes">Number of fixes</label><input type="number" inputmode="numeric" id="fFixes" value="' + (draft.fixes || 1) + '"></div>' +
      '</div>';
    // rarely used → folded away (opens by itself when it has something in it)
    const hasExtras = !!(draft.notes || Number(draft.discount));
    const EXTRAS_HTML =
      '<details class="group extras"' + (hasExtras ? ' open' : '') + '><summary>Discount &amp; notes' +
      (hasExtras ? '' : '<span class="extras-hint">optional</span>') + '</summary>' +
      '<div class="field" id="wDiscount"><label for="fDiscount">Discount (₪)</label><input type="number" inputmode="decimal" id="fDiscount" value="' + (draft.discount || '') + '"></div>' +
      '<div class="field"><label for="fNotes">Notes</label><textarea id="fNotes" dir="auto">' + esc(draft.notes) + '</textarea></div>' +
      '</details>';
    const PAYMENTS_HTML = '<div class="group pay-group" id="payGroup"></div>';
    const SERVICES_FIRST = SERVICES_HTML + PAYMENTS_HTML;

    // name + date live in the top bar (where "Beauty by Limor" is); tap them to edit
    $sheetHead.innerHTML =

      '<div class="title-block">' +
      '<input type="text" id="fName" class="title-input" dir="auto" aria-label="Client name" value="' + esc(draft.name) + '" placeholder="New client name" autocomplete="off">' +
      '<div class="date-row"><input type="date" id="fDate" class="date-input" aria-label="Date" value="' + esc(draft.date) + '">' +
      (sibIndex >= 0 && siblings.length > 1
        ? '<span class="pos-nav">' +
          '<button type="button" class="pos-btn" id="prevVisit" aria-label="Previous client"' + (prevVisit ? '' : ' disabled') + '><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg></button>' +
          '<span class="pos">' + (sibIndex + 1) + ' of ' + siblings.length + '</span>' +
          '<button type="button" class="pos-btn" id="nextVisit" aria-label="Next client"' + (nextVisit ? '' : ' disabled') + '><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg></button>' +
          '</span>'
        : '') +
      '</div><button type="button" class="cl-line hidden" id="clientLine"></button></div>' +
      '<button class="close-btn" id="back" aria-label="Close"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button>';

    $sheetBody.innerHTML =
      '<div class="name-sugg hidden" id="nameSugg"></div>' +
      // everything that slides when you swipe sits in .swipe-pane (the Save bar stays put)
      '<div class="swipe-pane">' +
      '<div class="group quick-pay" id="quickPay"></div>' +
      '<div id="editArea">' +
      SERVICES_FIRST +
      EXTRAS_HTML +
      '</div></div>';
    $sheetFoot.innerHTML = '<div class="cost" id="liveCost"></div><button class="btn" id="saveBtn">Save</button>' +
      '<button class="btn" id="qpSave">Save payment</button>';

    const $ = (sel) => document.querySelector(sel); // ids are unique; name/date are in the top bar
    const show = (el, on) => el.classList.toggle('hidden', !on);

    // the list folds away to just the chosen products; a visit that already has products opens folded
    let prodOpen = !draft.products.length;
    function drawProducts() {
      const chosen = data.ref.products.filter((p) => draft.products.includes(p.name));
      $('#prodFold').setAttribute('aria-expanded', prodOpen);
      $('#prodSum').textContent = chosen.length ? chosen.length + ' chosen · ' + money(chosen.reduce((t, p) => t + (Number(p.price) || 0), 0)) : '';
      show($('#fProdSearch'), prodOpen);
      const q = $('#fProdSearch').value.trim().toLowerCase();
      const list = data.ref.products
        .filter((p) => !prodOpen ? draft.products.includes(p.name) : !q || p.name.toLowerCase().includes(q) || (p.english || '').toLowerCase().includes(q) || draft.products.includes(p.name));
      // this client's products first, in the order they were picked; the rest keep the sheet's order
      const pickedAt = (p) => { const i = draft.products.indexOf(p.name); return i === -1 ? Infinity : i; };
      list.sort((a, b) => pickedAt(a) - pickedAt(b));
      $('#fProducts').innerHTML = list.map((p) => {
        const on = draft.products.includes(p.name);
        return '<button type="button" class="chip' + (on ? ' on' : '') + (p.quantity <= 0 && !on ? ' out' : '') + '" data-v="' + esc(p.name) + '" dir="ltr">' +
          '<bdi>' + esc(p.name) + '</bdi> · ' + money(p.price) + '<span class="stock">' + p.quantity + ' in stock</span></button>';
      }).join('') || '<span class="hint">' + (prodOpen ? 'No products match.' : 'None chosen yet.') + '</span>';
      $('#fProducts').querySelectorAll('.chip').forEach((c) => {
        c.onclick = () => {
          const v = c.dataset.v;
          draft.products = draft.products.includes(v) ? draft.products.filter((x) => x !== v) : draft.products.concat(v);
          drawProducts(); update();
        };
      });
    }

    function readInputs() {
      draft.name = $('#fName').value;
      draft.date = $('#fDate').value;
      $sheet.querySelectorAll('#wAmounts input[data-svc]').forEach((i) => { draft.amounts[i.dataset.svc] = i.value; });
      draft.fixes = $('#fFixes').value;
      draft.discount = $('#fDiscount').value;
      draft.notes = $('#fNotes').value;
    }

    // one amount box per ticked ₪0 service, in the order of the services (redrawn only when that list changes)
    let amountsShown = null;
    function drawAmounts() {
      const list = draft.services.filter(isAmountService);
      const key = list.join('|');
      if (key === amountsShown) return;
      amountsShown = key;
      const box = $('#wAmounts');
      box.innerHTML = list.map((svc) =>
        '<div class="field"><label>' + esc(svc) + ' (₪)</label><input type="number" inputmode="decimal" data-svc="' + esc(svc) + '" placeholder="Amount" value="' +
        (draft.amounts[svc] ? esc(String(draft.amounts[svc])) : '') + '"></div>').join('');
      box.querySelectorAll('input').forEach((i) => { i.oninput = update; });
    }

    // ── names already in the sheet: suggested while typing, and a line that opens the client's history ──
    function drawClientLine() {
      const c = clientInfo(draft.name), line = $('#clientLine');
      show(line, !!c);
      if (c) line.innerHTML = '<span>' + esc([plural(c.visits, 'visit'), c.usual ? 'usually ' + c.usual : ''].filter(Boolean).join(' · ')) + '</span><b>History ›</b>';
    }
    function drawSuggestions(on) {
      const box = $('#nameSugg'), q = methodKey(draft.name);
      const list = on && q ? findClients(q, 6).list : [];
      const done = !list.length || (list.length === 1 && list[0][0] === draft.name.trim());
      show(box, !done);
      box.innerHTML = done ? '' : list.map((c) => '<button type="button" data-name="' + esc(c[0]) + '"><b><bdi>' + esc(c[0]) + '</bdi></b><small>' + esc(clientSub(c)) + '</small></button>').join('');
      box.querySelectorAll('button').forEach((b) => {
        b.onclick = () => {
          $('#fName').value = b.dataset.name;
          $('#fName').blur(); // the keyboard goes away, so the services show
          update(); drawSuggestions(false); fitPopup();
        };
      });
      fitPopup();
    }

    // A visit from an earlier day keeps the price it was charged, as long as nothing that sets the
    // price is changed (same rule as samePricing_ in Code.gs): prices may have gone up since.
    function priceKept() {
      if (isNew || !visit.date || visit.date >= localToday()) return false;
      const s = draft.services, list = (a) => a.slice().sort().join('|');
      const amounts = (a) => s.filter((x) => Number((a || {})[x]) > 0).sort().map((x) => x + ':' + Number(a[x])).join('|');
      return list(s) === list(visit.services) && list(s.includes('Products') ? draft.products : []) === list(visit.products) &&
        amounts(draft.amounts) === amounts(visit.amounts) && (Number(draft.discount) || 0) === (Number(visit.discount) || 0) &&
        (!s.includes('Fix') || (Number(draft.fixes) || 1) === (Number(visit.fixes) || 1));
    }
    const draftCost = () => priceKept() ? visit.cost : draft.services.length ? calcCost(draft) : 0;

    function update() {
      readInputs();
      drawClientLine();
      const s = draft.services;
      show($('#wProducts'), s.includes('Products'));
      drawAmounts();
      show($('#wFixes'), s.includes('Fix'));
      show($('#wDiscount'), s.length > 0);
      if (mode === 'edit') $('#liveCost').textContent = s.length || draftCost() > 0 ? money(draftCost()) : '—';
      drawPayments();
      previewTotal();
      fitPopup();
    }

    /**
     * The popup is only as tall as the name → Payments block ("Add payment" included), so the frosted
     * list shows around it. Discount & notes and Remove are further down: scroll inside the popup.
     */
    function fitPopup() {
      if (mode !== 'edit') { $sheetBody.style.maxHeight = ''; markMore(); return; }
      const end = $('#payGroup');
      if (!end) return;
      // offsetTop is measured from the nearest positioned box, so add them up until the popup itself
      let y = 0;
      for (let el = end; el && el !== $sheet; el = el.offsetParent) y += el.offsetTop;
      $sheetBody.style.maxHeight = Math.ceil(y - $sheetBody.offsetTop + end.offsetHeight + 12) + 'px';
      markMore();
    }
    function markMore() {
      $sheet.classList.toggle('has-more', $sheetBody.scrollTop + $sheetBody.clientHeight < $sheetBody.scrollHeight - 4);
    }
    $sheetBody.onscroll = markMore;

    // ── "Add payment" first (opened from Unpaid) ──
    const usual = usualMethod(visit); // the method this client usually pays with, picked in advance
    let qpMethod = usual;
    let qpTip = null;          // null = not touched (use the visit's own tip)
    let qpTipOpen = false;
    let qpAmountTyped = null;  // an amount typed by hand wins over the automatic "what's left"
    const savedTip = () => (visit.services.includes('Tip') ? Number((visit.amounts || {}).Tip) || 0 : 0);
    const currentTip = () => (qpTip === null ? savedTip() : qpTip);
    function tipPending() { return mode === 'pay' && currentTip() !== savedTip(); }
    // cost / left with the tip being typed (before it's saved)
    function qpNumbers() {
      finishVisit(visit);
      const tip = currentTip();
      const cost = visit.cost - savedTip() + tip;
      const services = visit.services.filter((x) => x !== 'Tip').concat(tip > 0 ? ['Tip'] : []);
      return { tip, cost, left: cost - visit.totalPaid, services };
    }
    function refreshQpNumbers() {
      const n = qpNumbers();
      const sv = $('#quickPay .qp-services'); if (sv) sv.textContent = (n.services.join(', ') || 'No services yet') + ' · ' + money(n.cost);
      const lb = $('#qpLeft'); if (lb) { lb.textContent = money(n.left); lb.className = n.left > 0 ? 'partial' : 'paid'; }
      if (qpAmountTyped === null && $('#qpAmount')) $('#qpAmount').value = Math.max(n.left, 0) || '';
      $('#liveCost').textContent = n.left > 0 ? 'Left ' + money(n.left) : '';
    }

    function drawQuickPay() {
      const q = $('#quickPay');
      const n = qpNumbers();
      if (n.tip > 0) qpTipOpen = true;
      const left = Math.max(n.left, 0);
      q.innerHTML =
        '<div class="qp-head"><span class="qp-title">Add payment</span>' +
        '<button type="button" class="btn-edit" id="editServices"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>Edit services</button></div>' +
        '<div class="qp-sum"><span class="qp-services">' + esc(n.services.join(', ') || 'No services yet') + ' · ' + money(n.cost) + '</span>' +
        '<span class="pill ' + statusClass(visit.status) + '">' + visit.status + '</span></div>' +
        '<div class="pay-sum"><span>Paid <b>' + money(visit.totalPaid) + '</b></span><span>Left <b id="qpLeft" class="' + (n.left > 0 ? 'partial' : 'paid') + '">' + money(n.left) + '</b></span></div>' +
        '<div class="field"><span class="flabel">Method' + (usual ? '<span class="usual-tag">Usually pays with ' + esc(usual) + '</span>' : '') + '</span>' + methodTiles('qpMethods', qpMethod) + '</div>' +
        '<div class="field row"><div><label for="qpAmount">Amount (₪)</label><input type="number" inputmode="decimal" id="qpAmount" value="' + (qpAmountTyped !== null ? qpAmountTyped : (left || '')) + '"></div>' +
        '<div><label for="qpDate">Date</label><input type="date" id="qpDate" value="' + esc(localToday()) + '"></div></div>' +
        // tip: a dashed "+ Add tip" until tapped, then an amount field
        (qpTipOpen
          ? '<div class="qp-tip"><label for="qpTip">Tip (₪)</label><div class="qp-tip-row">' +
            '<input type="number" inputmode="decimal" id="qpTip" placeholder="0" value="' + (n.tip || '') + '">' +
            '<button type="button" class="qp-tip-remove" id="qpTipRemove" aria-label="Remove tip"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div></div>'
          : '<button type="button" class="qp-add-tip" id="addTip"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>Add tip</button>') +
        (visit.payments.length
          ? '<div class="pay-list qp-payments">' + visit.payments.map((p) =>
              '<button class="pay-item" data-pid="' + esc(p.id) + '"><span><span class="m">' + esc(p.method) + '</span> <span class="d">' + esc(dmy(p.date)) + '</span></span><span class="m">' + money(p.amount) + '</span></button>').join('') + '</div>'
          : '');
      wireTiles(q, 'qpMethods', (v) => { qpMethod = v; });
      q.querySelectorAll('[data-pid]').forEach((b) => { b.onclick = () => paymentSheet(visit.payments.find((p) => p.id === b.dataset.pid)); });
      $('#qpAmount').oninput = (e) => { qpAmountTyped = e.target.value; };
      if ($('#addTip')) $('#addTip').onclick = () => { qpTipOpen = true; drawQuickPay(); fitPopup(); $('#qpTip').focus(); };
      if ($('#qpTip')) $('#qpTip').oninput = (e) => { qpTip = Math.max(0, Number(e.target.value) || 0); refreshQpNumbers(); };
      if ($('#qpTipRemove')) $('#qpTipRemove').onclick = () => { qpTip = 0; qpTipOpen = false; drawQuickPay(); fitPopup(); };
      $('#editServices').onclick = () => {
        mode = 'edit';
        applyMode();
        if (!reduceMotion) $('#editArea').animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: EASE });
      };
      if (mode === 'pay') $('#liveCost').textContent = n.left > 0 ? 'Left ' + money(n.left) : '';
    }

    /** Put the tip into the visit (Tip service + Tip column), the same way Edit services does. */
    function applyTipToDraft(tip) {
      const chip = $('#fServices .chip[data-v="Tip"]');
      const box = $sheet.querySelector('#wAmounts input[data-svc="Tip"]');
      if (tip > 0) {
        if (!draft.services.includes('Tip')) { draft.services = draft.services.concat('Tip'); draft.services.sort((a, b) => services.indexOf(a) - services.indexOf(b)); }
        draft.amounts.Tip = String(tip);
        if (box) box.value = tip;
        if (chip) chip.classList.add('on');
      } else {
        draft.services = draft.services.filter((x) => x !== 'Tip');
        delete draft.amounts.Tip;
        if (box) box.value = '';
        if (chip) chip.classList.remove('on');
      }
      update();
    }

    function applyMode() {
      const pay = mode === 'pay';
      $('#quickPay').classList.toggle('hidden', !pay);
      $('#editArea').classList.toggle('hidden', pay);
      $('#saveBtn').classList.toggle('hidden', pay);
      $('#qpSave').classList.toggle('hidden', !pay);
      if (pay) drawQuickPay(); else update();
      $sheetBody.scrollTop = 0;
      fitPopup();
    }

    $('#qpSave').onclick = () => {
      const amount = Number($('#qpAmount').value);
      const date = $('#qpDate').value || localToday();
      if (!qpMethod) { toast('Choose a payment method', true); return; }
      if (!(amount > 0)) { toast('Amount must be more than 0', true); return; }
      if (!validate()) return;
      if (tipPending()) applyTipToDraft(currentTip());
      const committed = isNew || dirty(); // e.g. the name was changed in the header, or a tip was added
      const target = committed ? commitVisit() : visit;
      const pay = { id: tempId('tmpP-'), method: qpMethod, amount, date };
      target.payments.push(pay);
      rememberMethod(target.name, qpMethod);
      finishVisit(target); upsertLocal(target);
      const visitKey = target.id;
      enqueue({
        action: 'savePayment', visitKey, label: 'Saving payment ' + money(amount),
        payload: () => ({ payment: { id: idMap[pay.id] || null, visitId: realId(visitKey), method: pay.method, amount, date } }),
        onOk: (sv, morePending) => {
          idMap[pay.id] = sv.savedPaymentId; pay.id = sv.savedPaymentId;
          if (!morePending) applyToOpenForm(sv, visitKey);
        }
      });
      if (target.status === 'Paid') {
        // paid in full → no longer unpaid: close and let the list update
        toast('Paid in full');
        location.hash = '#' + backTo;
        return;
      }
      toast('Payment saved');
      qpMethod = usual;
      if (committed) showSaved(target); else drawQuickPay();
    };

    // the daily total above the sheet climbs as services are picked (and drops back if you close without saving)
    function previewTotal() {
      if (!sheet.open || sheet.under !== 'today' || !data.today || !document.getElementById('todayTotal')) return;
      const today = localToday();
      let total = data.today.summary.total, count = data.today.summary.count;
      if (isNew || dirty()) {
        const saved = data.today.visits.find((v) => realId(v.id) === realId(visit.id));
        if (saved) { total -= saved.cost; count -= 1; }
        if (draft.date === today && (draft.name.trim() || draft.services.length)) {
          total += draftCost();
          count += 1;
        }
      }
      countTo(total, count, data.today.date).run();
    }

    // cost to use for the balance: live (unsaved edits) or the stored cost (unchanged visit)
    function currentCost() {
      if (isNew || dirty()) return draftCost();
      return visit.cost;
    }

    function drawPayments() {
      const g = $('#payGroup');
      const preview = finishVisit(Object.assign({}, visit, {
        cost: currentCost(), costBlank: draft.services.length === 0 && !(currentCost() > 0), payments: visit.payments
      }));
      if (preview.status === 'Paid') preview.balance = Math.min(preview.balance, 0); // marked Paid without a payment (older visits)
      g.innerHTML =
        '<div class="pay-head"><span class="flabel">Payments</span>' +
        '<span class="pill ' + statusClass(preview.status) + '">' + preview.status + '</span></div>' +
        '<div class="pay-sum"><span>Paid <b>' + money(preview.totalPaid) + '</b></span>' +
        '<span>Left <b class="' + (preview.balance > 0 ? 'partial' : 'paid') + '">' + money(preview.balance) + '</b></span></div>' +
        (visit.payments.length
          ? '<div class="pay-list">' + visit.payments.map((p) =>
              '<button class="pay-item" data-pid="' + esc(p.id) + '"><span><span class="m">' + esc(p.method) + '</span> <span class="d">' + esc(dmy(p.date)) + '</span></span><span class="m">' + money(p.amount) + '</span></button>'
            ).join('') + '</div>'
          : '') +
        '<button class="btn secondary pay-add" id="addPay">+ Add payment</button>';
      g.querySelectorAll('[data-pid]').forEach((b) => {
        b.onclick = () => paymentSheet(visit.payments.find((p) => p.id === b.dataset.pid));
      });
      g.querySelector('#addPay').onclick = () => {
        if (!validate()) return;
        paymentSheet(null, Math.max(preview.balance, 0));
      };
    }

    let initial = null;
    const dirty = () => { readInputs(); return initial !== null && (JSON.stringify(draft) !== initial || tipPending()); };

    function validate() {
      readInputs();
      if (!draft.name.trim()) { toast('Please enter a name', true); $('#fName').focus(); return false; }
      // every ₪0 service needs its amount, or the receipt would have nothing to charge for it
      const missing = draft.services.filter(isAmountService).find((svc) => !(Number(draft.amounts[svc]) > 0));
      if (missing) {
        toast('Enter the amount for ' + missing, true);
        if (mode !== 'edit') { mode = 'edit'; applyMode(); }
        const box = $sheet.querySelector('#wAmounts input[data-svc="' + CSS.escape(missing) + '"]'); if (box) box.focus();
        return false;
      }
      return true;
    }

    /**
     * Saves the visit as it is on screen: updates the phone's lists right away and
     * queues the save for Google. Returns the updated visit (does not leave the screen).
     */
    function commitVisit() {
      readInputs();
      const s = draft.services;
      const oldProducts = isNew ? [] : visit.products;
      const kept = priceKept();
      const updated = finishVisit(Object.assign({}, visit, {
        name: draft.name.trim(), date: draft.date || localToday(),
        services: s.slice(),
        products: s.includes('Products') ? draft.products.slice() : [],
        amounts: Object.fromEntries(s.filter(isAmountService).map((svc) => [svc, Number(draft.amounts[svc]) || 0])),
        fixes: s.includes('Fix') ? (Number(draft.fixes) || 1) : '',
        discount: s.length ? Number(draft.discount) || 0 : 0,
        notes: draft.notes, isNew: false,
        payments: visit.payments.slice()
      }), true);
      if (kept) finishVisit(Object.assign(updated, { cost: visit.cost, costBlank: visit.costBlank }));
      adjustStockLocal(oldProducts, updated.products);
      upsertLocal(updated);
      const visitKey = updated.id;
      const wasNew = isNew;
      const payload = Object.assign({}, draft, { isNew: wasNew, products: updated.products });
      enqueue({
        action: 'saveVisit', visitKey, label: 'Saving ' + updated.name,
        payload: () => ({ visit: Object.assign({}, payload, { id: wasNew ? '' : realId(visitKey) }) }),
        onOk: (sv, morePending) => {
          if (wasNew) {
            idMap[visitKey] = sv.id;
            // if this visit is open on screen, quietly switch the address to the real id
            if (location.hash.indexOf('#visit/' + encodeURIComponent(visitKey)) === 0) {
              history.replaceState(null, '', visitHash(sv.id, backTo));
            }
          }
          if (!morePending) applyToOpenForm(sv, visitKey);
        }
      });
      return updated;
    }

    /** After saving visit + payment together, show the saved form (instant, no reload). */
    function showSaved(v) {
      history.replaceState(null, '', visitHash(v.id, backTo));
      drawVisitForm(v, backTo, mode);
    }

    function paymentSheet(p, suggested) {
      let method = p ? p.method : usualMethod({ name: draft.name, payments: visit.payments });
      openSheet(
        '<h2>' + (p ? 'Edit payment' : 'Add payment') + '</h2>' +
        (isNew || dirty() ? '<p>The visit is saved together with the payment.</p>' : '') +
        '<div class="group">' +
        '<div class="field"><span class="flabel">Method</span>' + methodTiles('mChips', method) + '</div>' +
        '<div class="field row"><div><label>Amount (₪)</label><input type="number" inputmode="decimal" id="mAmount" value="' + (p ? p.amount : (suggested || '')) + '"></div>' +
        '<div><label>Date</label><input type="date" id="mDate" value="' + esc(p ? p.date : localToday()) + '"></div></div>' +
        '</div>' +
        '<div class="stack"><button class="btn" id="mSave">Save payment</button>' +
        (p ? '<button class="btn danger" id="mDelete">Delete payment</button>' : '') +
        '<button class="btn secondary" id="mCancel">Cancel</button></div>',
        (el, close) => {
          wireTiles(el, 'mChips', (v) => { method = v; });
          el.querySelector('#mCancel').onclick = close;
          el.querySelector('#mSave').onclick = () => {
            const amount = Number(el.querySelector('#mAmount').value);
            const date = el.querySelector('#mDate').value || localToday();
            if (!method) { toast('Choose a payment method', true); return; }
            if (!(amount > 0)) { toast('Amount must be more than 0', true); return; }
            // unsaved services / new client → save the visit first (same queue, so it reaches Google first)
            const committed = isNew || dirty();
            const target = committed ? commitVisit() : visit;
            const pay = p ? target.payments.find((x) => x.id === p.id) : { id: tempId('tmpP-') };
            Object.assign(pay, { method, amount, date });
            if (!p) target.payments.push(pay);
            if (!p) rememberMethod(target.name, method);
            finishVisit(target); upsertLocal(target);
            const visitKey = target.id;
            enqueue({
              action: 'savePayment', visitKey, label: 'Saving payment ' + money(amount),
              payload: () => ({ payment: { id: pay.id.indexOf('tmpP-') === 0 ? (idMap[pay.id] || null) : pay.id, visitId: realId(visitKey), method, amount, date } }),
              onOk: (sv, morePending) => {
                if (pay.id.indexOf('tmpP-') === 0) { idMap[pay.id] = sv.savedPaymentId; pay.id = sv.savedPaymentId; }
                if (!morePending) applyToOpenForm(sv, visitKey);
              }
            });
            close();
            toast(committed ? 'Visit and payment saved' : 'Payment saved');
            if (committed) showSaved(target); else { update(); if (mode === 'pay') drawQuickPay(); }
          };
          if (p) el.querySelector('#mDelete').onclick = async () => {
            if (!(await confirmSheet('Delete this payment?', money(p.amount) + ' · ' + p.method, 'Delete', true))) return;
            const committed = dirty();
            const target = committed ? commitVisit() : visit;
            target.payments = target.payments.filter((x) => x.id !== p.id);
            finishVisit(target); upsertLocal(target);
            const visitKey = target.id;
            enqueue({
              action: 'deletePayment', visitKey, label: 'Deleting payment ' + money(p.amount),
              payload: () => ({ paymentId: realId(p.id) }),
              onOk: (sv, morePending) => { if (!morePending) applyToOpenForm(sv, visitKey); }
            });
            close(); toast('Payment deleted');
            if (committed) showSaved(target); else { update(); if (mode === 'pay') drawQuickPay(); }
          };
        }
      );
    }

    // the server's answer for this visit arrived → update local lists and this form's payments
    function applyServerVisit(sv, visitKey) {
      upsertLocal(sv, visitKey);
      if (state.form === formToken && (realId(visit.id) === realId(visitKey) || visit.id === sv.id)) {
        visit.id = sv.id; visit.rowNumber = sv.rowNumber; visit.paid = sv.paid; visit.cost = sv.cost;
        visit.payments = sv.payments;
        drawPayments();
        if (mode === 'pay') drawQuickPay();
        fitPopup();
      }
    }

    // events
    $('#back').onclick = async () => {
      if (dirty() && !(await confirmSheet('Discard changes?', 'Your changes to this visit have not been saved.', 'Discard', true))) return;
      location.hash = '#' + backTo;
    };
    $('#fServices').querySelectorAll('.chip').forEach((c) => {
      c.onclick = () => {
        const v = c.dataset.v;
        draft.services = draft.services.includes(v) ? draft.services.filter((x) => x !== v) : draft.services.concat(v);
        draft.services.sort((a, b) => services.indexOf(a) - services.indexOf(b));
        c.classList.toggle('on');
        update();
      };
    });
    ['#fFixes', '#fDiscount', '#fName', '#fDate', '#fNotes'].forEach((s) => { $(s).oninput = update; });
    $('#fName').addEventListener('input', () => drawSuggestions(true));
    $('#fName').onkeydown = (e) => { if (e.key === 'Enter') { drawSuggestions(false); $('#fName').blur(); } };
    // moving on to another box: the name is as typed, so the suggestions go away
    $sheetBody.onfocusin = (e) => { if (e.target.matches('input, textarea')) drawSuggestions(false); };
    $('#clientLine').onclick = () => {
      $('#fName').blur();
      const c = clientInfo(draft.name);
      if (!c) return;
      // an extra step in the phone's history, so its back button closes the page and keeps the form
      history.pushState(null, '', location.href);
      let hide = null;
      const onPop = () => { window.removeEventListener('popstate', onPop); hide(); };
      window.addEventListener('popstate', onPop);
      hide = showClient(c.name, () => history.back(), async (id) => {
        if (realId(id) === realId(visit.id)) { history.back(); return; }
        if (dirty() && !(await confirmSheet('Discard changes?', 'Your changes to this visit have not been saved.', 'Discard', true))) return;
        window.removeEventListener('popstate', onPop);
        location.replace(visitHash(id, 'clients/' + encodeURIComponent(c.name)));
      });
    };
    state.clientsLoaded = () => { if (state.form === formToken) drawClientLine(); };
    $('#fProdSearch').oninput = drawProducts;
    $('#prodFold').onclick = () => {
      prodOpen = !prodOpen;
      if (!prodOpen) { $('#fProdSearch').value = ''; $('#fProdSearch').blur(); }
      drawProducts(); fitPopup();
      // folded from far down the list: bring the Products box back into view
      const above = $sheetBody.getBoundingClientRect().top - $('#wProducts').getBoundingClientRect().top;
      if (!prodOpen && above > 0) $sheetBody.scrollTop -= above;
      markMore();
    };

    $('#saveBtn').onclick = () => {
      if (!validate()) return;
      const updated = commitVisit();
      toast('Saved');
      if (isNew) showSaved(updated); // stay, so a payment can still be added
      else location.hash = '#' + backTo;
    };

    const formToken = { visitKey: visit.id, apply: applyServerVisit };
    state.form = formToken;

    drawProducts();
    update();
    initial = JSON.stringify(draft);
    applyMode();
    setupSwipe();
    $sheetBody.scrollTop = 0;
    sheet.id = visit.id;
    state.formPreview = () => { if (state.form === formToken) previewTotal(); };
    // a client not drawn in the list yet (just added): re-draw the list first, then line up its card
    const inList = Array.prototype.some.call($view.querySelectorAll('.card[data-id]'), (c) => realId(c.dataset.id) === realId(visit.id));
    if (!isNew && !inList) refreshUnderlay(); else placeStrip();

    // ── swipe left / right between clients ──
    function setupSwipe() {
      const pane = $sheetBody.querySelector('.swipe-pane');
      if (!pane || (!prevVisit && !nextVisit)) return;
      let sx = null, sy = 0, t0 = 0, pid = null, decided = false, dragging = false, suppressClick = false;
      const reset = () => { sx = null; pid = null; decided = false; dragging = false; };

      pane.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        if (e.target.closest('input, textarea, select')) return; // let text selection work
        sx = e.clientX; sy = e.clientY; t0 = performance.now(); pid = e.pointerId; decided = false; dragging = false;
      });
      pane.addEventListener('pointermove', (e) => {
        if (sx === null || e.pointerId !== pid) return;
        const dx = e.clientX - sx, dy = e.clientY - sy;
        if (!decided) {
          if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
          decided = true;
          dragging = Math.abs(dx) > Math.abs(dy) * 1.2; // mostly sideways = swipe, otherwise normal scrolling
          if (!dragging) { reset(); return; }
          try { pane.setPointerCapture(pid); } catch (err) { /* ignore */ }
        }
        const target = dx < 0 ? nextVisit : prevVisit;
        pane.style.transform = 'translateX(' + (target ? dx : dx * 0.25) + 'px)'; // resist at the ends
      });
      const end = async (e) => {
        if (sx === null || e.pointerId !== pid) return;
        const wasDragging = dragging, dx = e.clientX - sx, ms = performance.now() - t0;
        reset();
        if (!wasDragging) return;
        suppressClick = true; // the finger lifting after a swipe is not a tap on a chip
        setTimeout(() => { suppressClick = false; }, 0); // …but the next real tap is
        const target = dx < 0 ? nextVisit : prevVisit;
        const W = pane.offsetWidth;
        const far = Math.abs(dx) > W * 0.25 || Math.abs(dx) / Math.max(ms, 1) > 0.5;
        if (!target || !far) { springBack(dx); return; }
        if (dirty() && !(await confirmSheet('Discard changes?', 'Your changes to this visit have not been saved.', 'Discard', true))) { springBack(dx); return; }
        const dir = dx < 0 ? 1 : -1;
        await pane.animate([{ transform: 'translateX(' + dx + 'px)' }, { transform: 'translateX(' + (-dir * W) + 'px)' }],
          { duration: reduceMotion ? 1 : 150, easing: 'ease-in', fill: 'forwards' }).finished;
        showSibling(target, dir);
      };
      pane.addEventListener('pointerup', end);
      pane.addEventListener('pointercancel', (e) => { if (e.pointerId === pid) { const was = dragging; reset(); if (was) springBack(0); } });
      pane.addEventListener('click', (e) => { if (suppressClick) { e.stopPropagation(); e.preventDefault(); suppressClick = false; } }, true);

      function springBack(dx) {
        pane.animate([{ transform: 'translateX(' + dx + 'px)' }, { transform: 'translateX(0)' }],
          { duration: reduceMotion ? 1 : 220, easing: 'cubic-bezier(0.22,1,0.36,1)' });
        pane.style.transform = '';
      }
    }

    async function goSibling(target, dir) {
      if (!target) return;
      if (dirty() && !(await confirmSheet('Discard changes?', 'Your changes to this visit have not been saved.', 'Discard', true))) return;
      showSibling(target, dir);
    }
    const prevBtn = document.getElementById('prevVisit'), nextBtn = document.getElementById('nextVisit');
    if (prevBtn) prevBtn.onclick = () => goSibling(prevVisit, -1);
    if (nextBtn) nextBtn.onclick = () => goSibling(nextVisit, 1);

    function showSibling(target, dir) {
      state.morphId = target.id; // going back lands on this client's card
      history.replaceState(null, '', visitHash(target.id, backTo));
      drawVisitForm(JSON.parse(JSON.stringify(target)), backTo, mode);
      if (reduceMotion) return;
      const W = $sheetBody.offsetWidth;
      const ease = { duration: 240, easing: 'cubic-bezier(0.22,1,0.36,1)' };
      $sheetBody.querySelector('.swipe-pane').animate([{ transform: 'translateX(' + (dir * W) + 'px)' }, { transform: 'translateX(0)' }], ease);
      $sheetHead.querySelector('.title-block').animate([{ opacity: 0, transform: 'translateX(' + (dir * 24) + 'px)' }, { opacity: 1, transform: 'translateX(0)' }], ease);
    }
  }

  // ───────────── notifications (OneSignal) ─────────────
  // the on/off switch lives in Settings (side menu)
  let pushStarted = false, pushReady = false, pushError = '';

  function pushOn() {
    try { return !!(pushReady && window.OneSignal && window.OneSignal.User.PushSubscription.optedIn); } catch (e) { return false; }
  }
  const pushAvailable = () => pushStarted;
  function updateBell() {
    if (state.route === 'settings' && !$modalRoot.children.length) renderSettings();
  }
  function initPush() {
    const appId = data && data.ref && data.ref.push && data.ref.push.appId;
    if (!appId || pushStarted) return;
    // iPhone: only a web app opened from the Home Screen can get notifications
    if (!('serviceWorker' in navigator) || !('Notification' in window)) return;
    pushStarted = true;
    const base = location.pathname.replace(/[^/]*$/, ''); // e.g. /beauty-app/ on GitHub Pages
    window.OneSignalDeferred = window.OneSignalDeferred || [];
    window.OneSignalDeferred.push(async (OneSignal) => {
      try {
        await OneSignal.init({
          appId,
          serviceWorkerPath: base.slice(1) + 'push/onesignal/OneSignalSDKWorker.js',
          serviceWorkerParam: { scope: base + 'push/onesignal/' },
          welcomeNotification: { disable: true } // no "Thanks for subscribing" message (it can't use the BL badge)
        });
        pushReady = true;
        // each phone is known by its person (Avi / Limor), so Apps Script can notify both
        if (data.ref.user) await OneSignal.login(String(data.ref.user));
        OneSignal.User.PushSubscription.addEventListener('change', updateBell);
        updateBell();
      } catch (e) {
        pushError = 'OneSignal could not start: ' + ((e && e.message) || e);
        console.error(pushError, e);
      }
    });
    const sdk = document.createElement('script');
    sdk.src = 'https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.page.js';
    sdk.defer = true;
    sdk.onerror = () => { pushError = "Couldn't reach OneSignal. An ad blocker or Private DNS setting on this phone may be blocking it."; };
    document.head.appendChild(sdk);
    // still nothing after 20 s: say so instead of 'loading' forever
    setTimeout(() => { if (!pushReady && !pushError) pushError = 'OneSignal is taking too long to start (20 s). Check the internet connection, then close and reopen the app.'; }, 20000);
  }
  async function togglePush() {
    if (!pushReady) { toast(pushError || 'Notifications are still loading, try again in a moment', !!pushError); return; }
    const OS = window.OneSignal;
    try {
      if (pushOn()) {
        await OS.User.PushSubscription.optOut();
        toast('Notifications off');
      } else {
        await OS.Notifications.requestPermission();
        if (OS.Notifications.permission) {
          await OS.User.PushSubscription.optIn();
          toast("Notifications on: you'll hear when a product runs out");
        } else {
          toast("Notifications are blocked. Allow them for this app in the phone's Settings.", true);
        }
      }
    } catch (e) {
      toast('Could not change notifications: ' + e.message, true);
    }
    updateBell();
  };

  // ───────────── side menu: tap the logo (top left) to open or close it ─────────────
  const $menuBtn = document.getElementById('menuBtn');
  const $drawer = document.createElement('div');
  $drawer.className = 'drawer-layer';
  const DI = (d) => '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
  $drawer.innerHTML =
    '<div class="drawer-catch"></div>' +
    '<nav class="drawer" id="drawer" aria-label="Menu">' +
    '<img src="icons/logo-full.svg" alt="Beauty by Limor" class="drawer-logo">' +
    '<a href="#clients" data-tab="clients">' + DI('<circle cx="9" cy="8" r="4"/><path d="M2 21c0-4 3-6.5 7-6.5s7 2.5 7 6.5"/><path d="M16 4.3a4 4 0 0 1 0 7.4M18.5 15c2.2.9 3.5 3 3.5 6"/>') + '<span>Clients</span></a>' +
    '<a href="#prices" data-tab="prices">' + DI('<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>') + '<span>Prices</span></a>' +
    '<a href="#report" data-tab="report">' + DI('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>') + '<span>Report</span></a>' +
    '<a href="#settings" data-tab="settings">' + DI('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>') + '<span>Settings</span></a>' +
    '</nav>';
  document.body.appendChild($drawer);
  function openDrawer() {
    if (sheet.open) return; // a client is open: close it first
    $drawer.classList.add('open');
    $menuBtn.setAttribute('aria-expanded', 'true');
  }
  function closeDrawer() {
    $drawer.classList.remove('open');
    $menuBtn.setAttribute('aria-expanded', 'false');
  }
  $menuBtn.onclick = () => { if ($drawer.classList.contains('open')) closeDrawer(); else openDrawer(); };
  $drawer.querySelector('.drawer-catch').onclick = closeDrawer;
  // tapping the screen you're already on just closes the menu
  $drawer.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => { if (location.hash.split('/')[0] === a.getAttribute('href')) closeDrawer(); }));
  // drag the menu to the left to close it
  (function dragDrawer() {
    const nav = $drawer.querySelector('.drawer');
    let sx = null, dx = 0;
    nav.addEventListener('pointerdown', (e) => { sx = e.clientX; dx = 0; });
    nav.addEventListener('pointermove', (e) => {
      if (sx === null) return;
      dx = Math.min(0, e.clientX - sx);
      if (dx < -8) { nav.style.transition = 'none'; nav.style.transform = 'translateX(' + dx + 'px)'; }
    });
    const end = () => {
      if (sx === null) return;
      sx = null; nav.style.transition = ''; nav.style.transform = '';
      if (dx < -60) closeDrawer();
    };
    nav.addEventListener('pointerup', end);
    nav.addEventListener('pointercancel', end);
  })();
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });

  // ───────────── router ─────────────
  function route() {
    if (!store.get(KEY_STORAGE) || !data || !data.ref) {
      if (store.get(KEY_STORAGE) && !data) {
        // signed in but no data on this phone yet
        $view.innerHTML = skeleton(4);
        api('sync').then((d) => { data = { ref: d.ref, today: d.today, unpaid: d.unpaid, change: d.change, syncedAt: Date.now() }; persist(); route(); lookAhead(); })
          .catch((e) => { $view.innerHTML = '<div class="empty">' + esc(e.message) + '<br><br><button class="btn small" onclick="location.reload()">Try again</button></div>'; });
        return;
      }
      renderLogin();
      return;
    }
    document.body.classList.remove('login-open');
    setTopbarHeight();
    initPush();

    const hash = location.hash.replace(/^#/, '') || 'today';
    const [path, query] = hash.split('?');
    const from = new URLSearchParams(query || '').get('from');
    const parts = path.split('/');
    const name = parts[0];
    if (!['today', 'unpaid', 'prices', 'report', 'settings', 'visit', 'new', 'day', 'clients'].includes(name)) { location.hash = '#today'; return; }
    const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !isNaN(new Date(d + 'T12:00:00')) && d < localToday();
    if (name === 'day' && !isDay(parts[1])) { location.replace('#today'); return; }
    const isSheet = name === 'visit' || name === 'new';
    const under = isSheet ? (name === 'new' ? 'today' : (from && (from === 'unpaid' || from.indexOf('clients') === 0 || from.indexOf('report/') === 0 || (from.indexOf('day/') === 0 && isDay(from.slice(4)))) ? from : 'today')) : name === 'day' ? path : name;
    state.route = name;
    state.form = null;
    state.formPreview = null;
    state.clientsLoaded = null;
    state.monthLoaded = null;
    state.day = name === 'day' ? parts[1] : null;
    document.querySelectorAll('.tabbar a, .drawer a').forEach((a) => a.classList.toggle('active', a.dataset.tab === under.split('/')[0].replace(/^day$/, 'today')));
    closeDrawer();
    setScreenTitle(under);
    $modalRoot.innerHTML = '';

    if (!isSheet) {
      if (sheet.open) hideSheet(sheet.dragOffset); else if (!(name === 'report' && state.underlay === 'report' && $view.dataset.month === currentReportMonth())) window.scrollTo(0, 0); // opening a line keeps the page where it is
      $view.dataset.month = name === 'report' ? currentReportMonth() : '';
      sheet.dragOffset = 0;
      state.underlay = under;
      if (name === 'today') renderToday();
      else if (name === 'unpaid') renderUnpaid();
      else if (name === 'report') {
        renderReport(parts[1]);
        const [, , kind, line, client] = parts.map(decodeURIComponent), month = currentReportMonth();
        if (client) showClient(client, () => { location.hash = reportHash(month, kind, line); }, (id) => { location.hash = visitHash(id, path); });
        else if (REPORT_LINES[kind] || (line && (kind === 'paid' || kind === 'service'))) showReportLine(month, kind, line);
      }
      else if (name === 'settings') renderSettings();
      else if (name === 'day') renderDay(state.day);
      else if (name === 'clients') {
        renderClients();
        const who = decodeURIComponent(path.slice(8));
        if (who) showClient(who, () => { location.hash = '#clients'; }, (id) => { location.hash = visitHash(id, path); });
      }
      else renderPrices();
    } else {
      // the list stays where it is; only draw it if it isn't the one on screen
      if (state.underlay !== under || !$view.querySelector('.summary')) {
        state.underlay = under;
        drawUnder(under);
      }
      if (clientsStale()) loadDays(localToday()); // names for the suggestions
      renderVisit(name === 'new' ? null : decodeURIComponent(parts[1] || ''), under);
    }

    // quietly refresh in the background when the data is getting old
    if (['today', 'unpaid', 'prices', 'day', 'clients'].includes(name) && Date.now() - (data.syncedAt || 0) > STALE_MS) scheduleSync(0);
  }

  $refresh.onclick = () => { if (data) sync(true); };
  window.addEventListener('hashchange', route);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && stockWaiting()) flushStock(); // send stock taps before the phone sleeps
    if (document.visibilityState === 'visible' && data) scheduleSync(0);
  });

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
    // A new version was uploaded: the app opens from the phone's copy (instant), and switches to the
    // new version as soon as it is safe — now if nothing is open or being saved, else when the app is put away.
    let hadController = !!navigator.serviceWorker.controller, updateReady = false;
    const safeToReload = () => !queue.length && !queueRunning && !stockWaiting() && !$modalRoot.children.length && !state.form && !sheet.open &&
      ['today', 'unpaid', 'prices', 'report', 'settings', 'day', 'clients'].includes(state.route);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) { hadController = true; return; } // first install, nothing to update
      updateReady = true;
      if (document.visibilityState === 'visible' && safeToReload()) location.reload();
    });
    document.addEventListener('visibilitychange', () => {
      if (updateReady && document.visibilityState === 'hidden' && safeToReload()) location.reload();
    });
  }

  // the sticky Today total sits right under the top bar, whatever its height on this phone
  const setTopbarHeight = () => document.documentElement.style.setProperty('--topbar-h', document.querySelector('.topbar').offsetHeight + 'px');
  setTopbarHeight();
  window.addEventListener('resize', setTopbarHeight);

  route();
  if (data && store.get(KEY_STORAGE)) scheduleSync(0); // fresh data on every app open
  setInterval(() => {
    if (document.visibilityState === 'visible' && data && store.get(KEY_STORAGE) && !queueRunning) sync();
  }, AUTO_SYNC_MS);

  // ── near real time: a tiny check every 10 s while the app is on screen ──
  // Apps Script adds 1 to a counter on every save (from either phone). When the number here
  // is behind, something changed → run the normal sync, which redraws the list (never an open form).
  let checking = false;
  async function checkForChanges() {
    if (checking || syncing || queueRunning || stockWaiting() || document.visibilityState !== 'visible' || !data || !store.get(KEY_STORAGE)) return;
    checking = true;
    try {
      const r = await api('changes');
      if (r && typeof r.change === 'number' && r.change !== data.change) sync();
    } catch (e) { /* stays quiet; the next check or the 2-minute sync will catch up */ }
    finally { checking = false; }
  }
  setInterval(checkForChanges, CHANGE_CHECK_MS);
})();
