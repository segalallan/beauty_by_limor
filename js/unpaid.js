// Unpaid screen, and the Create receipt button.
'use strict';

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
