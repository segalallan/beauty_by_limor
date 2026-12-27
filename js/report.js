// Report screen: one month, and the clients behind each line.
'use strict';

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
