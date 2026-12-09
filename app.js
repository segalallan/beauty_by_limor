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
  const AUTO_SYNC_MS = 2 * 60 * 1000; // ...and every 2 minutes while the app is open
  const UNPAID_FROM_ROW = 1856; // keep in sync with Code.gs

  const $view = document.getElementById('view');
  const $modalRoot = document.getElementById('modalRoot');
  const $toast = document.getElementById('toast');
  const $refresh = document.getElementById('refreshBtn');
  const $topForm = document.createElement('div');
  $topForm.className = 'topbar-form';
  $refresh.parentNode.insertBefore($topForm, $refresh);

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
  function calcCost(v) {
    const priceOf = {};
    data.ref.prices.forEach((p) => { priceOf[p.service] = p.price; });
    let total = 0;
    v.services.forEach((s) => { if (s !== 'Fix' && priceOf[s] !== undefined) total += priceOf[s]; });
    if (v.services.includes('Fix')) total += (Number(v.fixes) || 0) * (priceOf.Fix || 0);
    if (v.services.includes('Design')) total += Number(v.designFee) || 0;
    if (v.services.includes('Tip')) total += Number(v.tip) || 0;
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
    return all.find((v) => v.id === id) || null;
  }

  const inThisMonth = (v) => !!(v && v.name && v.date && v.date.slice(0, 7) === localToday().slice(0, 7));

  /** Keep the "December: ₪X · N clients" line right without re-reading the sheet. */
  function adjustMonth(prev, next) {
    if (!data.unpaid || !data.unpaid.month) return;
    const m = data.unpaid.month;
    if (inThisMonth(prev)) { m.total -= prev.cost || 0; m.count -= 1; }
    if (inThisMonth(next)) { m.total += next.cost || 0; m.count += 1; }
  }

  /** Put a visit into the right local lists (or take it out), then recompute today's summary. */
  function upsertLocal(v, oldId) {
    const today = localToday();
    const key = oldId || v.id;
    const prev = findLocal(key) || (v.id !== key ? findLocal(v.id) : null);
    adjustMonth(prev ? { name: prev.name, date: prev.date, cost: prev.cost } : null, v);
    const strip = (list) => list.filter((x) => x.id !== key && x.id !== v.id);
    if (data.today) {
      data.today.visits = strip(data.today.visits);
      if (v.name && v.date === today) data.today.visits.push(v);
      data.today.visits.sort((a, b) => (a.rowNumber || 1e9) - (b.rowNumber || 1e9));
      data.today.summary = { total: data.today.visits.reduce((s, x) => s + x.cost, 0), count: data.today.visits.length };
    }
    if (data.unpaid) {
      data.unpaid.visits = strip(data.unpaid.visits);
      if (v.name && v.status !== 'Paid' && v.cost > 0 && (!v.rowNumber || v.rowNumber >= UNPAID_FROM_ROW)) data.unpaid.visits.push(v);
      data.unpaid.visits.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : (a.rowNumber || 1e9) - (b.rowNumber || 1e9));
    }
    persist();
  }

  function removeLocal(id) {
    adjustMonth(findLocal(id), null);
    if (data.today) {
      data.today.visits = data.today.visits.filter((x) => x.id !== id);
      data.today.summary = { total: data.today.visits.reduce((s, x) => s + x.cost, 0), count: data.today.visits.length };
    }
    if (data.unpaid) data.unpaid.visits = data.unpaid.visits.filter((x) => x.id !== id);
    persist();
  }

  function adjustStockLocal(oldList, newList) {
    data.ref.products.forEach((p) => {
      if (newList.includes(p.name) && !oldList.includes(p.name)) p.quantity -= 1;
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
  document.body.appendChild($status);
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

  function enqueue(op) {
    queue.push(op);
    runQueue();
  }

  async function runQueue() {
    if (queueRunning) return;
    queueRunning = true; setBusy();
    opsDone = 0;
    while (queue.length) {
      const op = queue[0];
      const total = opsDone + queue.length;
      const counter = total > 1 ? ' <small>(' + (opsDone + 1) + ' of ' + total + ')</small>' : '';
      const label = esc(op.label || 'Saving');
      // stage 1: request leaves the phone; stage 2: Google is writing to the sheet
      showStage('<b>' + label + '</b>' + counter + ' · Sending to Google…', 15);
      clearTimeout(stageTimer);
      stageTimer = setTimeout(() => showStage('<b>' + label + '</b>' + counter + ' · Updating the sheet…', 70), 600);
      try {
        const result = await api(op.action, op.payload());
        clearTimeout(stageTimer);
        queue.shift();
        opsDone++;
        if (op.onOk) op.onOk(result, queue.some((q) => q.visitKey && q.visitKey === op.visitKey));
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
  let syncing = false, syncTimer = null;

  function scheduleSync(ms) {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => sync(), ms || 0);
  }

  // Silent background check for changes made elsewhere (e.g. by the other phone).
  async function sync(manual) {
    if (manual === true) { manualSync = true; setBusy(); }
    if (queueRunning || syncing) { if (!syncing && !queueRunning) scheduleSync(500); if (queueRunning) { manualSync = false; setBusy(); } return; }
    syncing = true;
    try {
      const d = await api('sync');
      if (queueRunning || queue.length) return; // newer local changes on the way; try again after them
      data = { ref: d.ref, today: d.today, unpaid: d.unpaid, syncedAt: Date.now() };
      persist();
      // refresh the visible list (never a form, so typed text is never lost)
      if (!$modalRoot.children.length) {
        if (state.route === 'today') renderToday();
        else if (state.route === 'unpaid') renderUnpaid();
        else if (state.route === 'prices') renderPrices();
      }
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
    data = null;
    renderLogin();
  }

  function renderLogin(message) {
    state.route = 'login';
    document.body.classList.add('login-open');
    $view.innerHTML =
      '<div class="login">' +
      '<img src="icons/icon-192.png" alt="">' +
      '<h1>Beauty by Limor</h1>' +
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
        data = { ref: d.ref, today: d.today, unpaid: d.unpaid, syncedAt: Date.now() };
        persist();
        document.body.classList.remove('login-open');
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
  function cardHtml(v, amountField, hideDate) {
    const amount = amountField === 'balance' ? v.balance : v.cost;
    const showAmount = !(amountField === 'cost' && v.costBlank);
    const cls = amountField === 'cost' ? statusClass(v.status) : (v.status === 'Partial' ? 'partial' : '');
    const sub = [hideDate ? '' : dmy(v.date), v.services.join(', ')].filter(Boolean).join(' · ');
    return '<button class="card" data-id="' + esc(v.id) + '">' +
      '<div class="avatar" dir="auto">' + esc(initials(v.name)) + '</div>' +
      '<div class="card-main"><div class="card-name" dir="auto">' + esc(v.name) + '</div>' +
      '<div class="card-sub">' + esc(sub) + '</div></div>' +
      '<div class="card-amount ' + cls + '">' + (showAmount ? money(amount) : '') +
      '<small>' + (amountField === 'balance' ? 'left to pay' : (v.costBlank ? '' : v.status)) + '</small></div>' +
      '</button>';
  }

  function bindCards(from) {
    $view.querySelectorAll('.card[data-id]').forEach((c) => {
      c.onclick = () => {
        // the tapped name will morph into the top bar
        const nameEl = c.querySelector('.card-name');
        if (nameEl) nameEl.style.viewTransitionName = 'client-name';
        state.morphId = c.dataset.id;
        location.hash = '#visit/' + encodeURIComponent(c.dataset.id) + '?from=' + from;
      };
    });
    // coming back from a visit: its card is where the top-bar name morphs back to
    if (state.morphId && morphing) {
      const card = Array.prototype.find.call($view.querySelectorAll('.card[data-id]'), (x) => realId(x.dataset.id) === realId(state.morphId));
      const nameEl = card && card.querySelector('.card-name');
      if (nameEl) nameEl.style.viewTransitionName = 'client-name';
    }
  }

  // ───────────── screen transitions ─────────────
  let morphing = false;
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function withTransition(fn) {
    if (!document.startViewTransition || reduceMotion) { fn(); return; }
    morphing = true;
    const t = document.startViewTransition(() => { fn(); });
    t.finished.finally(() => {
      morphing = false;
      document.querySelectorAll('.card-name').forEach((n) => { n.style.viewTransitionName = ''; });
    });
  }

  function skeleton(n) {
    let s = '<div class="cards">';
    for (let i = 0; i < n; i++) s += '<div class="skeleton"></div>';
    return s + '</div>';
  }

  function renderToday() {
    const d = data.today;
    if (!d || d.date !== localToday()) {
      // new day: yesterday's list is no use; wait for the sync that is already running
      $view.innerHTML = skeleton(4);
      scheduleSync(0);
      return;
    }
    const list = d.visits.length
      ? '<div class="cards">' + d.visits.map((v) => cardHtml(v, 'cost', true)).join('') + '</div>'
      : '<div class="empty"><div class="big">🌿</div>No clients for today yet.</div>';
    $view.innerHTML =
      '<div class="summary sticky compact"><div class="value">Today: ' + money(d.summary.total) + ' · ' + d.summary.count + ' clients</div>' +
      '<div class="label">' + esc(dmy(d.date)) + '</div></div>' +
      list;
    bindCards('today');
  }

  function renderUnpaid() {
    const d = data.unpaid;
    if (!d) { $view.innerHTML = skeleton(5); scheduleSync(0); return; }
    const owed = d.visits.reduce((s, v) => s + v.balance, 0);
    $view.innerHTML =
      '<div class="summary"><div class="label">This month</div>' +
      '<div class="value">' + esc(monthName(localToday())) + ': ' + money(d.month.total) + ' · ' + d.month.count + ' clients</div></div>' +
      (d.visits.length
        ? '<div class="section-title">' + d.visits.length + ' unpaid · ' + money(owed) + ' to collect</div>' +
          '<div class="cards">' + d.visits.map((v) => cardHtml(v, 'balance')).join('') + '</div>'
        : '<div class="empty"><div class="big">✨</div>Everything is paid.</div>');
    bindCards('unpaid');
  }

  function renderPrices() {
    $view.innerHTML =
      '<div class="group">' +
      data.ref.prices.map((p) =>
        '<button class="pay-item" data-service="' + esc(p.service) + '"><span class="m">' + esc(p.service) + '</span><span>' + money(p.price) + '</span></button>'
      ).join('') +
      '</div>' +
      '<button class="btn secondary" id="addPrice">+ Add service</button>' +
      '<p class="hint">A price of 0 means there is no fixed price (for example Products or Tip).</p>';
    $view.querySelectorAll('[data-service]').forEach((b) => {
      b.onclick = () => editPrice(data.ref.prices.find((p) => p.service === b.dataset.service));
    });
    document.getElementById('addPrice').onclick = () => editPrice(null);
  }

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

  // ───────────── visit form ─────────────
  function blankVisit() {
    return {
      id: tempId('tmp-'), isNew: true, name: '', date: localToday(), cost: 0, costBlank: true,
      services: [], products: [], designFee: 0, discount: 0, tip: 0, fixes: 1, notes: '',
      paid: false, payments: [], totalPaid: 0, balance: 0, status: 'Unpaid'
    };
  }

  function renderVisit(id, from) {
    document.body.classList.add('form-open');
    if (!id) { drawVisitForm(blankVisit(), 'today'); return; }
    const local = findLocal(realId(id));
    if (local) { drawVisitForm(JSON.parse(JSON.stringify(local)), from); return; }
    // not in the local lists (e.g. an old link): load it
    $view.innerHTML = skeleton(3);
    api('visit', { id: realId(id) })
      .then((v) => { if (state.route === 'visit') drawVisitForm(v, from); })
      .catch((e) => { $view.innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; });
  }

  function drawVisitForm(visit, from) {
    const backTo = from || 'today';
    const draft = {
      name: visit.name, date: visit.date,
      services: visit.services.slice(), products: visit.products.slice(),
      designFee: visit.designFee, tip: visit.tip, fixes: visit.fixes === '' ? 1 : visit.fixes,
      discount: visit.discount, notes: visit.notes
    };
    const isNew = !!visit.isNew;
    const services = data.ref.prices.map((p) => p.service);
    draft.services.forEach((s) => { if (!services.includes(s)) services.push(s); });

    const SERVICES_HTML =
      '<div class="group">' +
      '<div class="field"><span class="flabel">Services</span><div class="chips" id="fServices">' +
      services.map((s) => '<button type="button" class="chip' + (draft.services.includes(s) ? ' on' : '') + '" data-v="' + esc(s) + '">' + esc(s) + '</button>').join('') +
      '</div></div>' +
      '<div class="field" id="wProducts"><span class="flabel">Products</span><input class="input" id="fProdSearch" placeholder="Search products…" dir="auto" style="margin-bottom:8px"><div class="chips" id="fProducts"></div></div>' +
      '<div class="field" id="wDesign"><label for="fDesign">Design fee (₪)</label><input type="number" inputmode="decimal" id="fDesign" value="' + (draft.designFee || 0) + '"></div>' +
      '<div class="field" id="wFixes"><label for="fFixes">Number of fixes</label><input type="number" inputmode="numeric" id="fFixes" value="' + (draft.fixes || 1) + '"></div>' +
      '<div class="field" id="wTip"><label for="fTip">Tip (₪)</label><input type="number" inputmode="decimal" id="fTip" value="' + (draft.tip || '') + '"></div>' +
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
    const PAYMENTS_FIRST = PAYMENTS_HTML + SERVICES_HTML;

    // name + date live in the top bar (where "Beauty by Limor" is); tap them to edit
    $topForm.innerHTML =
      '<button class="icon-btn back-btn" id="back" aria-label="Back"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg></button>' +
      '<div class="title-block">' +
      '<input type="text" id="fName" class="title-input" dir="auto" aria-label="Client name" value="' + esc(draft.name) + '" placeholder="New client name" autocomplete="off">' +
      '<input type="date" id="fDate" class="date-input" aria-label="Date" value="' + esc(draft.date) + '">' +
      '</div>';

    $view.innerHTML =
      // opened from Unpaid → payments come first, services below
      (backTo === 'unpaid' ? PAYMENTS_FIRST : SERVICES_FIRST) +
      EXTRAS_HTML +

      (!isNew
        ? '<div class="section-title">Remove</div><div class="stack">' +
          '<button class="btn danger" id="removeClient">Remove client (empty this row)</button>' +
          '<button class="btn secondary" id="deleteVisit" style="color:var(--red)">Delete row permanently</button></div>'
        : '') +

      '<div class="save-bar"><div class="inner"><div class="cost" id="liveCost"></div>' +
      '<button class="btn" id="saveBtn">Save</button></div></div>';

    const $ = (sel) => document.querySelector(sel); // ids are unique; name/date are in the top bar
    const show = (el, on) => el.classList.toggle('hidden', !on);

    function drawProducts() {
      const q = $('#fProdSearch').value.trim().toLowerCase();
      const list = data.ref.products
        .filter((p) => !q || p.name.toLowerCase().includes(q) || (p.english || '').toLowerCase().includes(q) || draft.products.includes(p.name));
      $('#fProducts').innerHTML = list.map((p) => {
        const on = draft.products.includes(p.name);
        return '<button type="button" class="chip' + (on ? ' on' : '') + (p.quantity <= 0 && !on ? ' out' : '') + '" data-v="' + esc(p.name) + '" dir="ltr">' +
          '<bdi>' + esc(p.name) + '</bdi> · ' + money(p.price) + '<span class="stock">' + p.quantity + ' in stock</span></button>';
      }).join('') || '<span class="hint">No products match.</span>';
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
      draft.designFee = $('#fDesign').value;
      draft.fixes = $('#fFixes').value;
      draft.tip = $('#fTip').value;
      draft.discount = $('#fDiscount').value;
      draft.notes = $('#fNotes').value;
    }

    function update() {
      readInputs();
      const s = draft.services;
      show($('#wProducts'), s.includes('Products'));
      show($('#wDesign'), s.includes('Design'));
      show($('#wFixes'), s.includes('Fix'));
      show($('#wTip'), s.includes('Tip'));
      show($('#wDiscount'), s.length > 0);
      $('#liveCost').textContent = s.length ? money(calcCost(draft)) : '—';
      drawPayments();
    }

    // cost to use for the balance: live (unsaved edits) or the stored cost (unchanged visit)
    function currentCost() {
      if (isNew || dirty()) return draft.services.length ? calcCost(draft) : 0;
      return visit.cost;
    }

    function drawPayments() {
      const g = $('#payGroup');
      const preview = finishVisit(Object.assign({}, visit, {
        cost: currentCost(), costBlank: draft.services.length === 0, payments: visit.payments
      }));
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
    const dirty = () => { readInputs(); return initial !== null && JSON.stringify(draft) !== initial; };

    function validate() {
      readInputs();
      if (!draft.name.trim()) { toast('Please enter a name', true); $('#fName').focus(); return false; }
      if (draft.services.includes('Design') && draft.designFee === '') { toast('Design fee is required', true); return false; }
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
      const updated = finishVisit(Object.assign({}, visit, {
        name: draft.name.trim(), date: draft.date || localToday(),
        services: s.slice(),
        products: s.includes('Products') ? draft.products.slice() : [],
        designFee: s.includes('Design') ? Number(draft.designFee) || 0 : 0,
        tip: s.includes('Tip') ? Number(draft.tip) || 0 : 0,
        fixes: s.includes('Fix') ? (Number(draft.fixes) || 1) : '',
        discount: s.length ? Number(draft.discount) || 0 : 0,
        notes: draft.notes, isNew: false,
        payments: visit.payments.slice()
      }), true);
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
              history.replaceState(null, '', '#visit/' + encodeURIComponent(sv.id) + '?from=' + backTo);
            }
          }
          if (!morePending) applyToOpenForm(sv, visitKey);
        }
      });
      return updated;
    }

    /** After saving visit + payment together, show the saved form (instant, no reload). */
    function showSaved(v) {
      history.replaceState(null, '', '#visit/' + encodeURIComponent(v.id) + '?from=' + backTo);
      drawVisitForm(v, backTo);
    }

    function paymentSheet(p, suggested) {
      let method = p ? p.method : null;
      openSheet(
        '<h2>' + (p ? 'Edit payment' : 'Add payment') + '</h2>' +
        (isNew || dirty() ? '<p>The visit is saved together with the payment.</p>' : '') +
        '<div class="group">' +
        '<div class="field"><span class="flabel">Method</span><div class="chips" id="mChips">' +
        data.ref.methods.map((m) => '<button type="button" class="chip' + (m === method ? ' on' : '') + '" data-v="' + esc(m) + '">' + esc(m) + '</button>').join('') +
        '</div></div>' +
        '<div class="field row"><div><label>Amount (₪)</label><input type="number" inputmode="decimal" id="mAmount" value="' + (p ? p.amount : (suggested || '')) + '"></div>' +
        '<div><label>Date</label><input type="date" id="mDate" value="' + esc(p ? p.date : localToday()) + '"></div></div>' +
        '</div>' +
        '<div class="stack"><button class="btn" id="mSave">Save payment</button>' +
        (p ? '<button class="btn danger" id="mDelete">Delete payment</button>' : '') +
        '<button class="btn secondary" id="mCancel">Cancel</button></div>',
        (el, close) => {
          el.querySelectorAll('#mChips .chip').forEach((c) => {
            c.onclick = () => {
              method = c.dataset.v;
              el.querySelectorAll('#mChips .chip').forEach((x) => x.classList.toggle('on', x === c));
            };
          });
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
            if (committed) showSaved(target); else update();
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
            if (committed) showSaved(target); else update();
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
    ['#fDesign', '#fFixes', '#fTip', '#fDiscount', '#fName', '#fDate', '#fNotes'].forEach((s) => { $(s).oninput = update; });
    $('#fProdSearch').oninput = drawProducts;

    $('#saveBtn').onclick = () => {
      if (!validate()) return;
      const updated = commitVisit();
      toast('Saved');
      if (isNew) showSaved(updated); // stay, so a payment can still be added
      else location.hash = '#' + backTo;
    };

    if (!isNew) {
      $('#removeClient').onclick = async () => {
        if (!(await confirmSheet('Remove ' + (visit.name || 'this client') + '?', 'The row is emptied (name, services, notes, cost) so it can be reused. Payments stay in the Payments sheet.', 'Remove client', true))) return;
        const key = visit.id;
        adjustStockLocal(visit.products, []);
        removeLocal(key);
        enqueue({ action: 'removeClient', label: 'Removing ' + visit.name, visitKey: key, payload: () => ({ id: realId(key) }) });
        toast('Client removed');
        location.hash = '#' + backTo;
      };
      $('#deleteVisit').onclick = async () => {
        if (!(await confirmSheet('Delete this row permanently?', 'The visit and its payments are deleted from the sheet. This cannot be undone from the app.', 'Delete permanently', true))) return;
        const key = visit.id;
        adjustStockLocal(visit.products, []);
        removeLocal(key);
        enqueue({ action: 'deleteVisit', label: 'Deleting ' + visit.name, visitKey: key, payload: () => ({ id: realId(key) }) });
        toast('Deleted');
        location.hash = '#' + backTo;
      };
    }

    const formToken = { visitKey: visit.id, apply: applyServerVisit };
    state.form = formToken;

    drawProducts();
    update();
    initial = JSON.stringify(draft);
  }

  // ───────────── router ─────────────
  function route() {
    if (!store.get(KEY_STORAGE) || !data || !data.ref) {
      if (store.get(KEY_STORAGE) && !data) {
        // signed in but no data on this phone yet
        $view.innerHTML = skeleton(4);
        api('sync').then((d) => { data = { ref: d.ref, today: d.today, unpaid: d.unpaid, syncedAt: Date.now() }; persist(); route(); })
          .catch((e) => { $view.innerHTML = '<div class="empty">' + esc(e.message) + '<br><br><button class="btn small" onclick="location.reload()">Try again</button></div>'; });
        return;
      }
      renderLogin();
      return;
    }
    document.body.classList.remove('login-open');
    setTopbarHeight();

    const hash = location.hash.replace(/^#/, '') || 'today';
    const [path, query] = hash.split('?');
    const from = new URLSearchParams(query || '').get('from');
    const parts = path.split('/');
    const name = parts[0];
    state.route = name;
    state.form = null;
    document.body.classList.toggle('form-open', name === 'visit' || name === 'new');
    document.querySelectorAll('.tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.tab === name));
    $modalRoot.innerHTML = '';
    window.scrollTo(0, 0);

    if (name === 'today') renderToday();
    else if (name === 'unpaid') renderUnpaid();
    else if (name === 'prices') renderPrices();
    else if (name === 'visit') renderVisit(decodeURIComponent(parts[1] || ''), from);
    else if (name === 'new') renderVisit(null, 'today');
    else { location.hash = '#today'; return; }

    // quietly refresh in the background when the data is getting old
    if (['today', 'unpaid', 'prices'].includes(name) && Date.now() - (data.syncedAt || 0) > STALE_MS) scheduleSync(0);
  }

  $refresh.onclick = () => { if (data) sync(true); };
  // only opening / closing a client animates (the name morph); tab switches stay instant
  const isFormHash = (h) => /^#(visit|new)/.test(h || '');
  let lastHash = location.hash;
  window.addEventListener('hashchange', () => {
    const morph = isFormHash(lastHash) !== isFormHash(location.hash);
    lastHash = location.hash;
    if (morph) withTransition(route); else route();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && data) scheduleSync(0);
  });

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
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
})();
