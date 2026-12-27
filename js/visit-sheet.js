// The pop-up that holds a visit: opening, closing, dragging, the list behind it.
'use strict';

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
