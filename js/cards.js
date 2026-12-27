// The client card used on every list, and the rules for what counts as unpaid.
'use strict';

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
