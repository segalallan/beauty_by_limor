// Today screen: totals, count-up, earlier days.
'use strict';

// ── count-up: the daily total climbs (or drops) to its new value instead of jumping ──
const counter = { total: null, count: null, date: null, raf: 0 };
function countTo(total, count, date) {
  const startTotal = counter.date === date && counter.total !== null ? counter.total : total;
  const startCount = counter.date === date && counter.count !== null ? counter.count : count;
  return { from: startTotal, fromCount: startCount, run() {
    cancelAnimationFrame(counter.raf);
    const elT = document.getElementById('todayTotal'), elC = document.getElementById('todayCount');
    counter.date = date;
    if ((startTotal === total && startCount === count) || reduceMotion) {
      counter.total = total; counter.count = count;
      if (elT) elT.textContent = money(total);
      if (elC) elC.textContent = count;
      return;
    }
    const ms = 700, t0 = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - t0) / ms);
      const e = 1 - Math.pow(1 - t, 3); // fast start, gentle stop
      counter.total = Math.round(startTotal + (total - startTotal) * e);
      counter.count = Math.round(startCount + (count - startCount) * e);
      if (elT) elT.textContent = money(counter.total);
      if (elC) elC.textContent = counter.count;
      if (t < 1) counter.raf = requestAnimationFrame(step);
    };
    counter.raf = requestAnimationFrame(step);
  } };
}

function renderToday() {
  const d = data.today;
  if (!d || d.date !== localToday()) {
    // new day: start from an empty list right away (no waiting); the sync fills it in a moment
    data.today = { date: localToday(), summary: { total: 0, count: 0 }, visits: [] };
    persist();
    scheduleSync(0);
    renderToday();
    return;
  }
  const shownTotal = countTo(d.summary.total, d.summary.count, d.date);
  const list = d.visits.length
    ? '<div class="cards">' + d.visits.map(todayCardHtml).join('') + '</div>'
    : '<div class="empty">No clients today yet.<br><a class="btn small" href="#new">Add client</a></div>';
  const u = data.unpaid || {};
  const row = (total, count, label, href) => '<' + (href ? 'a href="' + href + '"' : 'div') + ' class="tot-row' + (href ? ' tot-link' : '') + '"><span class="tot">' + (total === null ? '—' : money(total)) + '</span>' +
    '<span class="tot-n">' + (count === null ? '' : plural(count, 'client')) + '</span><span class="tot-l">' + esc(label) + '<i></i></span></' + (href ? 'a' : 'div') + '>';
  $view.innerHTML =
    // Today / this week / this month, all the same look; tap to fold down to just today (remembered)
    '<div class="summary sticky totals' + (totalsOpen ? ' open' : '') + '">' +
    '<button type="button" class="tot-row tot-today" aria-expanded="' + totalsOpen + '" aria-label="Show or hide the week and month totals">' +
    '<span class="tot" id="todayTotal">' + money(shownTotal.from) + '</span>' +
    '<span class="tot-n"><span id="todayCount">' + shownTotal.fromCount + '</span> ' + (d.summary.count === 1 ? 'client' : 'clients') + '</span>' +
    '<span class="tot-l">Today<i><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></i></span></button>' +
    '<div class="tot-more">' +
    row(u.week ? u.week.total : null, u.week ? u.week.count : null, 'This week') +
    row(u.month ? u.month.total : null, u.month ? u.month.count : null, monthName(localToday()), '#report') +
    '</div></div>' +
    dayNav(d.date) + list;
  bindDayNav(d.date);
  const box = $view.querySelector('.totals');
  box.querySelector('.tot-today').onclick = () => {
    totalsOpen = !totalsOpen; store.set('bbl.totalsOpen', totalsOpen);
    box.classList.toggle('open', totalsOpen);
    box.querySelector('.tot-today').setAttribute('aria-expanded', totalsOpen);
    if (sheet.open) placeStrip();
  };
  bindCards('today');
  bindSwipePay();
  shownTotal.run();
}

// ───────────── earlier days: ‹ › under the totals, or pick a date ─────────────
const CHEV = (d) => '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + d + '"/></svg>';
function dayNav(date) {
  const isToday = date === localToday();
  return '<div class="day-nav">' +
    '<button type="button" class="icon-btn" id="dayPrev" aria-label="Day before">' + CHEV('M15 18l-6-6 6-6') + '</button>' +
    '<label class="day-pick"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4"/></svg>' +
    '<span>' + (isToday ? 'Earlier days' : esc(shortDate(date))) + '</span>' +
    '<input type="date" id="dayPick" aria-label="Choose a day" max="' + localToday() + '" value="' + esc(date) + '"></label>' +
    '<button type="button" class="icon-btn" id="dayNext" aria-label="Day after"' + (isToday ? ' disabled' : '') + '>' + CHEV('M9 18l6-6-6-6') + '</button></div>';
}
function bindDayNav(date) {
  const go = (d) => {
    if (!d || d === date) return;
    const to = d >= localToday() ? '#today' : '#day/' + d;
    // stepping through days doesn't pile up behind the phone's back button
    if (state.route === 'day') location.replace(to); else location.hash = to;
  };
  const pick = document.getElementById('dayPick');
  document.getElementById('dayPrev').onclick = () => go(shiftDay(date, -1));
  document.getElementById('dayNext').onclick = () => go(shiftDay(date, 1));
  pick.onclick = () => { try { pick.showPicker(); } catch (e) { /* opens by itself */ } };
  pick.onchange = () => go(pick.value);
}

function renderDay(date, error) {
  const visits = dayVisits[date];
  const total = visits ? visits.reduce((t, v) => t + v.cost, 0) : null;
  $view.innerHTML =
    '<div class="summary sticky totals"><div class="tot-row"><span class="tot">' + (visits ? money(total) : '—') + '</span>' +
    '<span class="tot-n">' + (visits ? plural(visits.length, 'client') : '') + '</span><span class="tot-l">' + esc(dayTitle(date)) + '</span></div></div>' +
    dayNav(date) +
    (visits
      ? (visits.length ? '<div class="cards">' + visits.map((v) => v.id ? todayCardHtml(v) : cardHtml(v, 'today')).join('') + '</div>' : '<div class="empty">No clients on this day.</div>')
      : error ? '<div class="empty">' + esc(error) + '<br><button type="button" class="btn small" id="dayRetry">Try again</button></div>' : skeleton(4));
  bindDayNav(date);
  bindCards('day/' + date);
  bindSwipePay();
  const retry = document.getElementById('dayRetry');
  if (retry) retry.onclick = () => renderDay(date);
  if (error) return;
  if (!visits || daysChange < sheetChange()) loadDays(date);
  else if (!dayVisits[shiftDay(date, -3)]) loadDays(shiftDay(date, -1)); // near the end of what's here: get the next two weeks ready
}
const dayTitle = (date) => date === shiftDay(localToday(), -1) ? 'Yesterday' : new Date(date + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'long' });

// Today's totals box: open (today, week, month) or folded to today only — remembered on this phone
let totalsOpen = store.get('bbl.totalsOpen') !== false;
