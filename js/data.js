// The visits kept on the phone: today, unpaid, earlier days, client history; local changes after a save.
'use strict';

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
