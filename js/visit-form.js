// The visit form: name, date, services, products, payments, saving.
'use strict';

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
