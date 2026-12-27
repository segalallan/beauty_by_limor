// Prices screen: services, products, stock.
'use strict';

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
