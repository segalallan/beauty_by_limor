/* Beauty by Limor — PWA front end (no build step, plain JavaScript) */
(function () {
  'use strict';

  const API_URL = (window.APP_CONFIG || {}).API_URL;
  const KEY_STORAGE = 'bbl.key';
  const CACHE_PREFIX = 'bbl.cache.';

  const $view = document.getElementById('view');
  const $modalRoot = document.getElementById('modalRoot');
  const $toast = document.getElementById('toast');
  const $refresh = document.getElementById('refreshBtn');

  const state = {
    ref: null,      // bootstrap data: prices, products, methods, user
    route: null
  };

  // ───────────── storage (wrapped: storage can fail in private mode) ─────────────
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* ignore */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } }
  };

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

  function toast(msg, isError) {
    $toast.textContent = msg;
    $toast.className = 'toast show' + (isError ? ' error' : '');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => { $toast.className = 'toast' + (isError ? ' error' : ''); }, isError ? 4000 : 2200);
  }

  function setRefreshing(on) { $refresh.classList.toggle('spinning', !!on); }

  // ───────────── cost calculation (same formula as AppSheet / Code.gs) ─────────────
  function calcCost(v) {
    const prices = state.ref.prices, products = state.ref.products;
    const priceOf = {};
    prices.forEach((p) => { priceOf[p.service] = p.price; });
    let total = 0;
    v.services.forEach((s) => { if (s !== 'Fix' && priceOf[s] !== undefined) total += priceOf[s]; });
    if (v.services.includes('Fix')) total += (Number(v.fixes) || 0) * (priceOf.Fix || 0);
    if (v.services.includes('Design')) total += Number(v.designFee) || 0;
    if (v.services.includes('Tip')) total += Number(v.tip) || 0;
    if (v.services.length) total -= Number(v.discount) || 0;
    if (v.services.includes('Products')) {
      const pp = {};
      products.forEach((p) => { pp[p.name] = p.price; });
      v.products.forEach((n) => { total += pp[n] || 0; });
    }
    return total;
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
    state.ref = null;
    renderLogin();
  }

  function renderLogin(message) {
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
        await loadRef();
        document.body.classList.remove('login-open');
        location.hash = '#today';
        route();
      } catch (e) {
        store.del(KEY_STORAGE);
        renderLogin(e.message);
      }
    };
    btn.onclick = go;
    input.onkeydown = (e) => { if (e.key === 'Enter') go(); };
  }

  async function loadRef() {
    const ref = await api('bootstrap');
    state.ref = ref;
    store.set(CACHE_PREFIX + 'ref', ref);
    return ref;
  }

  // ───────────── list screens ─────────────
  function cardHtml(v, amountField) {
    const amount = amountField === 'balance' ? v.balance : v.cost;
    const showAmount = !(amountField === 'cost' && v.costBlank);
    const cls = amountField === 'cost' ? statusClass(v.status) : (v.status === 'Partial' ? 'partial' : '');
    const sub = [dmy(v.date), v.services.join(', ')].filter(Boolean).join(' · ');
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
      c.onclick = () => { location.hash = '#visit/' + encodeURIComponent(c.dataset.id) + '?from=' + from; };
    });
  }

  function skeleton(n) {
    let s = '<div class="cards">';
    for (let i = 0; i < n; i++) s += '<div class="skeleton"></div>';
    return s + '</div>';
  }

  async function renderToday() {
    const cached = store.get(CACHE_PREFIX + 'today');
    const draw = (d) => {
      const list = d.visits.length
        ? '<div class="cards">' + d.visits.map((v) => cardHtml(v, 'cost')).join('') + '</div>'
        : '<div class="empty"><div class="big">🌿</div>No clients for today yet.</div>';
      $view.innerHTML =
        '<div class="summary"><div class="label">' + esc(dmy(d.date)) + '</div>' +
        '<div class="value">Today: ' + money(d.summary.total) + ' · ' + d.summary.count + ' clients</div></div>' +
        list +
        '<button class="fab" id="addClient"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>Add client</button>';
      bindCards('today');
      document.getElementById('addClient').onclick = () => { location.hash = '#new'; };
    };
    if (cached && cached.date === localToday()) draw(cached); else $view.innerHTML = skeleton(4);
    const d = await api('today');
    store.set(CACHE_PREFIX + 'today', d);
    if (state.route === 'today') draw(d);
  }

  async function renderUnpaid() {
    const cached = store.get(CACHE_PREFIX + 'unpaid');
    const draw = (d) => {
      const month = monthName(localToday());
      const owed = d.visits.reduce((s, v) => s + v.balance, 0);
      $view.innerHTML =
        '<div class="summary"><div class="label">This month</div>' +
        '<div class="value">' + esc(month) + ': ' + money(d.month.total) + ' · ' + d.month.count + ' clients</div></div>' +
        (d.visits.length
          ? '<div class="section-title">' + d.visits.length + ' unpaid · ' + money(owed) + ' to collect</div>' +
            '<div class="cards">' + d.visits.map((v) => cardHtml(v, 'balance')).join('') + '</div>'
          : '<div class="empty"><div class="big">✨</div>Everything is paid.</div>');
      bindCards('unpaid');
    };
    if (cached) draw(cached); else $view.innerHTML = skeleton(5);
    const d = await api('unpaid');
    store.set(CACHE_PREFIX + 'unpaid', d);
    if (state.route === 'unpaid') draw(d);
  }

  function renderPrices() {
    const draw = () => {
      $view.innerHTML =
        '<div class="group">' +
        state.ref.prices.map((p) =>
          '<button class="pay-item" data-service="' + esc(p.service) + '"><span class="m">' + esc(p.service) + '</span><span>' + money(p.price) + '</span></button>'
        ).join('') +
        '</div>' +
        '<button class="btn secondary" id="addPrice">+ Add service</button>' +
        '<p class="hint">A price of 0 means there is no fixed price (for example Products or Tip).</p>';
      $view.querySelectorAll('[data-service]').forEach((b) => {
        b.onclick = () => editPrice(state.ref.prices.find((p) => p.service === b.dataset.service));
      });
      document.getElementById('addPrice').onclick = () => editPrice(null);
    };
    draw();
    renderPrices.redraw = draw;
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
        el.querySelector('#pSave').onclick = async (e) => {
          e.target.disabled = true;
          try {
            const prices = await api('savePrice', {
              price: { service: el.querySelector('#pName').value, price: el.querySelector('#pPrice').value },
              originalService: p ? p.service : null
            });
            state.ref.prices = prices; store.set(CACHE_PREFIX + 'ref', state.ref);
            close(); toast('Saved'); renderPrices.redraw && renderPrices.redraw();
          } catch (err) { e.target.disabled = false; toast(err.message, true); }
        };
        if (p) el.querySelector('#pDelete').onclick = async () => {
          if (!(await confirmSheet('Delete "' + p.service + '"?', 'It will no longer be available for new visits.', 'Delete', true))) return;
          try {
            state.ref.prices = await api('deletePrice', { service: p.service });
            store.set(CACHE_PREFIX + 'ref', state.ref);
            close(); toast('Deleted'); renderPrices.redraw && renderPrices.redraw();
          } catch (err) { toast(err.message, true); }
        };
      }
    );
  }

  // ───────────── visit form ─────────────
  async function renderVisit(id, from) {
    document.body.classList.add('form-open');
    $view.innerHTML = skeleton(3);
    let visit;
    try {
      visit = id ? await api('visit', { id }) : await api('newVisit');
    } catch (e) {
      $view.innerHTML = '<div class="empty">' + esc(e.message) + '</div>';
      return;
    }
    drawVisitForm(visit, from);
  }

  function drawVisitForm(visit, from) {
    const backTo = from || 'today';
    const draft = {
      id: visit.id, isNew: !!visit.isNew, name: visit.name, date: visit.date,
      services: visit.services.slice(), products: visit.products.slice(),
      designFee: visit.designFee, tip: visit.tip, fixes: visit.fixes === '' ? 1 : visit.fixes,
      discount: visit.discount, notes: visit.notes
    };
    const saved = !visit.isNew;
    const services = state.ref.prices.map((p) => p.service);
    // keep any service the visit has even if it was removed from the price list
    draft.services.forEach((s) => { if (!services.includes(s)) services.push(s); });

    $view.innerHTML =
      '<div class="form-header"><button class="icon-btn" id="back" aria-label="Back"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg></button>' +
      '<h1>' + (saved ? 'Edit visit' : 'New client') + '</h1></div>' +

      '<div class="group">' +
      '<div class="field"><label for="fName">Name</label><input type="text" id="fName" dir="auto" value="' + esc(draft.name) + '" placeholder="Client name"></div>' +
      '<div class="field"><label for="fDate">Date</label><input type="date" id="fDate" value="' + esc(draft.date) + '"></div>' +
      '</div>' +

      '<div class="group">' +
      '<div class="field"><span class="flabel">Services</span><div class="chips" id="fServices">' +
      services.map((s) => '<button type="button" class="chip' + (draft.services.includes(s) ? ' on' : '') + '" data-v="' + esc(s) + '">' + esc(s) + '</button>').join('') +
      '</div></div>' +
      '<div class="field" id="wProducts"><span class="flabel">Products</span><input class="input" id="fProdSearch" placeholder="Search products…" dir="auto" style="margin-bottom:8px"><div class="chips" id="fProducts"></div></div>' +
      '<div class="field" id="wDesign"><label for="fDesign">Design fee (₪)</label><input type="number" inputmode="decimal" id="fDesign" value="' + (draft.designFee || 0) + '"></div>' +
      '<div class="field" id="wFixes"><label for="fFixes">Number of fixes</label><input type="number" inputmode="numeric" id="fFixes" value="' + (draft.fixes || 1) + '"></div>' +
      '<div class="field" id="wTip"><label for="fTip">Tip (₪)</label><input type="number" inputmode="decimal" id="fTip" value="' + (draft.tip || '') + '"></div>' +
      '<div class="field" id="wDiscount"><label for="fDiscount">Discount (₪)</label><input type="number" inputmode="decimal" id="fDiscount" value="' + (draft.discount || '') + '"></div>' +
      '<div class="field"><label for="fNotes">Notes</label><textarea id="fNotes" dir="auto">' + esc(draft.notes) + '</textarea></div>' +
      '</div>' +

      '<div class="section-title">Payments</div>' +
      '<div class="group" id="payGroup"></div>' +

      (saved
        ? '<div class="section-title">Remove</div><div class="stack">' +
          '<button class="btn danger" id="removeClient">Remove client (empty this row)</button>' +
          '<button class="btn secondary" id="deleteVisit" style="color:var(--red)">Delete row permanently</button></div>'
        : '') +

      '<div class="save-bar"><div class="inner"><div class="cost" id="liveCost"></div>' +
      '<button class="btn" id="saveBtn">Save</button></div></div>';

    const $ = (sel) => $view.querySelector(sel);

    function show(el, on) { el.classList.toggle('hidden', !on); }

    function drawProducts() {
      const q = $('#fProdSearch').value.trim().toLowerCase();
      const list = state.ref.products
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
      const cost = calcCost(draft);
      $('#liveCost').textContent = s.length ? money(cost) : '—';
      drawPayments(cost);
    }

    function drawPayments(cost) {
      const g = $('#payGroup');
      if (!saved) {
        g.innerHTML = '<div class="hint">Save the client first, then you can add payments.</div>';
        return;
      }
      const totalPaid = visit.payments.reduce((t, p) => t + p.amount, 0);
      const balance = (draft.services.length ? cost : 0) - totalPaid;
      const status = (draft.services.length && totalPaid > 0 && balance <= 0) ? 'Paid'
        : totalPaid > 0 ? 'Partial' : (visit.paid ? 'Paid' : 'Unpaid');
      g.innerHTML =
        '<div class="pay-list">' +
        (visit.payments.length
          ? visit.payments.map((p) =>
              '<button class="pay-item" data-pid="' + esc(p.id) + '"><div><div class="m">' + esc(p.method) + '</div><div class="d">' + esc(dmy(p.date)) + '</div></div><div class="m">' + money(p.amount) + '</div></button>'
            ).join('')
          : '<div class="hint">No payments yet.</div>') +
        '</div>' +
        '<div class="totals"><span class="muted">Total paid</span><span>' + money(totalPaid) + '</span>' +
        '<span class="muted">Balance</span><span class="big ' + (balance > 0 ? 'partial' : 'paid') + '">' + money(balance) + '</span>' +
        '<span class="muted">Status</span><span><span class="pill ' + statusClass(status) + '">' + status + '</span></span></div>' +
        '<div style="padding-bottom:12px"><button class="btn secondary" id="addPay">+ Add payment</button></div>';
      g.querySelectorAll('[data-pid]').forEach((b) => {
        b.onclick = () => paymentSheet(visit.payments.find((p) => p.id === b.dataset.pid));
      });
      g.querySelector('#addPay').onclick = () => {
        if (dirty()) { toast('Save your changes first', true); return; }
        paymentSheet(null, Math.max(balance, 0));
      };
    }

    let initial = null; // set after the first render, so number/text differences don't count as changes
    const dirty = () => { readInputs(); return initial !== null && JSON.stringify(draft) !== initial; };

    function paymentSheet(p, suggested) {
      const methods = state.ref.methods;
      let method = p ? p.method : null;
      openSheet(
        '<h2>' + (p ? 'Edit payment' : 'Add payment') + '</h2>' +
        '<div class="group">' +
        '<div class="field"><span class="flabel">Method</span><div class="chips" id="mChips">' +
        methods.map((m) => '<button type="button" class="chip' + (m === method ? ' on' : '') + '" data-v="' + esc(m) + '">' + esc(m) + '</button>').join('') +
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
          el.querySelector('#mSave').onclick = async (e) => {
            if (!method) { toast('Choose a payment method', true); return; }
            e.target.disabled = true; e.target.textContent = 'Saving…';
            try {
              visit = await api('savePayment', {
                payment: { id: p ? p.id : null, visitId: visit.id, method, amount: el.querySelector('#mAmount').value, date: el.querySelector('#mDate').value }
              });
              close(); toast('Payment saved'); invalidateLists(); update();
            } catch (err) { e.target.disabled = false; e.target.textContent = 'Save payment'; toast(err.message, true); }
          };
          if (p) el.querySelector('#mDelete').onclick = async () => {
            if (!(await confirmSheet('Delete this payment?', money(p.amount) + ' · ' + p.method, 'Delete', true))) return;
            try {
              visit = await api('deletePayment', { paymentId: p.id });
              close(); toast('Payment deleted'); invalidateLists(); update();
            } catch (err) { toast(err.message, true); }
          };
        }
      );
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
        // keep the same order as the price list
        draft.services.sort((a, b) => services.indexOf(a) - services.indexOf(b));
        c.classList.toggle('on');
        update();
      };
    });
    ['#fDesign', '#fFixes', '#fTip', '#fDiscount', '#fName', '#fDate', '#fNotes'].forEach((s) => { $(s).oninput = update; });
    $('#fProdSearch').oninput = drawProducts;

    $('#saveBtn').onclick = async (e) => {
      readInputs();
      if (!draft.name.trim()) { toast('Please enter a name', true); $('#fName').focus(); return; }
      if (draft.services.includes('Design') && draft.designFee === '') { toast('Design fee is required', true); return; }
      const btn = e.currentTarget;
      btn.disabled = true; btn.textContent = 'Saving…';
      try {
        const result = await api('saveVisit', { visit: draft });
        // stock changed → refresh product quantities in the background
        loadRef().catch(() => {});
        invalidateLists();
        toast('Saved');
        if (!saved) {
          // stay on the form (now saved) so a payment can be added right away
          location.replace('#visit/' + encodeURIComponent(result.id) + '?from=' + backTo);
        } else {
          location.hash = '#' + backTo;
        }
      } catch (err) {
        btn.disabled = false; btn.textContent = 'Save';
        toast(err.message, true);
      }
    };

    if (saved) {
      $('#removeClient').onclick = async () => {
        if (!(await confirmSheet('Remove ' + (visit.name || 'this client') + '?', 'The row is emptied (name, services, notes, cost) so it can be reused. Payments stay in the Payments sheet.', 'Remove client', true))) return;
        try { await api('removeClient', { id: visit.id }); invalidateLists(); toast('Client removed'); location.hash = '#' + backTo; }
        catch (err) { toast(err.message, true); }
      };
      $('#deleteVisit').onclick = async () => {
        if (!(await confirmSheet('Delete this row permanently?', 'The visit and its payments are deleted from the sheet. This cannot be undone from the app.', 'Delete permanently', true))) return;
        try { await api('deleteVisit', { id: visit.id }); invalidateLists(); toast('Deleted'); location.hash = '#' + backTo; }
        catch (err) { toast(err.message, true); }
      };
    }

    drawProducts();
    update();
    initial = JSON.stringify(draft);
  }

  function invalidateLists() {
    store.del(CACHE_PREFIX + 'today');
    store.del(CACHE_PREFIX + 'unpaid');
  }

  // ───────────── router ─────────────
  async function route() {
    if (!store.get(KEY_STORAGE)) { renderLogin(); return; }
    document.body.classList.remove('login-open');
    if (!state.ref) {
      state.ref = store.get(CACHE_PREFIX + 'ref');
      if (!state.ref) {
        $view.innerHTML = skeleton(4);
        try { await loadRef(); } catch (e) { $view.innerHTML = '<div class="empty">' + esc(e.message) + '<br><br><button class="btn small" onclick="location.reload()">Try again</button></div>'; return; }
      } else {
        loadRef().catch(() => {}); // refresh prices/products quietly
      }
    }

    const hash = location.hash.replace(/^#/, '') || 'today';
    const [path, query] = hash.split('?');
    const from = new URLSearchParams(query || '').get('from');
    const parts = path.split('/');
    const name = parts[0];
    state.route = name;
    document.body.classList.toggle('form-open', name === 'visit' || name === 'new');
    document.querySelectorAll('.tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.tab === name));
    $modalRoot.innerHTML = '';
    window.scrollTo(0, 0);

    setRefreshing(true);
    try {
      if (name === 'today') await renderToday();
      else if (name === 'unpaid') await renderUnpaid();
      else if (name === 'prices') renderPrices();
      else if (name === 'visit') await renderVisit(decodeURIComponent(parts[1] || ''), from);
      else if (name === 'new') await renderVisit(null, 'today');
      else { location.hash = '#today'; }
    } catch (e) {
      toast(e.message, true);
    } finally {
      setRefreshing(false);
    }
  }

  $refresh.onclick = async () => {
    setRefreshing(true);
    try { await loadRef(); } catch (e) { /* shown by route */ }
    route();
  };

  window.addEventListener('hashchange', route);
  // when the app comes back to the screen, refresh the list (not the form, to keep typed data)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && (state.route === 'today' || state.route === 'unpaid')) route();
  });

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  route();
})();
