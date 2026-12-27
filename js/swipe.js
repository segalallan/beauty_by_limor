// Swiping a card: left to set a service and pay, right to delete; the Undo bar.
'use strict';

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
