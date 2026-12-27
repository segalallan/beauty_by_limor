// Router (which screen to show) and everything that runs when the app opens. Must stay last.
'use strict';

// ───────────── router ─────────────
function route() {
  if (!store.get(KEY_STORAGE) || !data || !data.ref) {
    if (store.get(KEY_STORAGE) && !data) {
      // signed in but no data on this phone yet
      $view.innerHTML = skeleton(4);
      api('sync').then((d) => { data = { ref: d.ref, today: d.today, unpaid: d.unpaid, change: d.change, syncedAt: Date.now() }; persist(); route(); lookAhead(); })
        .catch((e) => { $view.innerHTML = '<div class="empty">' + esc(e.message) + '<br><br><button class="btn small" onclick="location.reload()">Try again</button></div>'; });
      return;
    }
    renderLogin();
    return;
  }
  document.body.classList.remove('login-open');
  setTopbarHeight();
  initPush();

  const hash = location.hash.replace(/^#/, '') || 'today';
  const [path, query] = hash.split('?');
  const from = new URLSearchParams(query || '').get('from');
  const parts = path.split('/');
  const name = parts[0];
  if (!['today', 'unpaid', 'prices', 'report', 'settings', 'visit', 'new', 'day', 'clients'].includes(name)) { location.hash = '#today'; return; }
  const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !isNaN(new Date(d + 'T12:00:00')) && d < localToday();
  if (name === 'day' && !isDay(parts[1])) { location.replace('#today'); return; }
  const isSheet = name === 'visit' || name === 'new';
  const under = isSheet ? (name === 'new' ? 'today' : (from && (from === 'unpaid' || from.indexOf('clients') === 0 || from.indexOf('report/') === 0 || (from.indexOf('day/') === 0 && isDay(from.slice(4)))) ? from : 'today')) : name === 'day' ? path : name;
  state.route = name;
  state.form = null;
  state.formPreview = null;
  state.clientsLoaded = null;
  state.monthLoaded = null;
  state.day = name === 'day' ? parts[1] : null;
  document.querySelectorAll('.tabbar a, .drawer a').forEach((a) => a.classList.toggle('active', a.dataset.tab === under.split('/')[0].replace(/^day$/, 'today')));
  closeDrawer();
  setScreenTitle(under);
  $modalRoot.innerHTML = '';

  if (!isSheet) {
    if (sheet.open) hideSheet(sheet.dragOffset); else if (!(name === 'report' && state.underlay === 'report' && $view.dataset.month === currentReportMonth())) window.scrollTo(0, 0); // opening a line keeps the page where it is
    $view.dataset.month = name === 'report' ? currentReportMonth() : '';
    sheet.dragOffset = 0;
    state.underlay = under;
    if (name === 'today') renderToday();
    else if (name === 'unpaid') renderUnpaid();
    else if (name === 'report') {
      renderReport(parts[1]);
      const [, , kind, line, client] = parts.map(decodeURIComponent), month = currentReportMonth();
      if (client) showClient(client, () => { location.hash = reportHash(month, kind, line); }, (id) => { location.hash = visitHash(id, path); });
      else if (REPORT_LINES[kind] || (line && (kind === 'paid' || kind === 'service'))) showReportLine(month, kind, line);
    }
    else if (name === 'settings') renderSettings();
    else if (name === 'day') renderDay(state.day);
    else if (name === 'clients') {
      renderClients();
      const who = decodeURIComponent(path.slice(8));
      if (who) showClient(who, () => { location.hash = '#clients'; }, (id) => { location.hash = visitHash(id, path); });
    }
    else renderPrices();
  } else {
    // the list stays where it is; only draw it if it isn't the one on screen
    if (state.underlay !== under || !$view.querySelector('.summary')) {
      state.underlay = under;
      drawUnder(under);
    }
    if (clientsStale()) loadDays(localToday()); // names for the suggestions
    renderVisit(name === 'new' ? null : decodeURIComponent(parts[1] || ''), under);
  }

  // quietly refresh in the background when the data is getting old
  if (['today', 'unpaid', 'prices', 'day', 'clients'].includes(name) && Date.now() - (data.syncedAt || 0) > STALE_MS) scheduleSync(0);
}

$refresh.onclick = () => { if (data) sync(true); };
window.addEventListener('hashchange', route);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && stockWaiting()) flushStock(); // send stock taps before the phone sleeps
  if (document.visibilityState === 'visible' && data) scheduleSync(0);
});

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
  // A new version was uploaded: the app opens from the phone's copy (instant), and switches to the
  // new version as soon as it is safe — now if nothing is open or being saved, else when the app is put away.
  let hadController = !!navigator.serviceWorker.controller, updateReady = false;
  const safeToReload = () => !queue.length && !queueRunning && !stockWaiting() && !$modalRoot.children.length && !state.form && !sheet.open &&
    ['today', 'unpaid', 'prices', 'report', 'settings', 'day', 'clients'].includes(state.route);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) { hadController = true; return; } // first install, nothing to update
    updateReady = true;
    if (document.visibilityState === 'visible' && safeToReload()) location.reload();
  });
  document.addEventListener('visibilitychange', () => {
    if (updateReady && document.visibilityState === 'hidden' && safeToReload()) location.reload();
  });
}

// the sticky Today total sits right under the top bar, whatever its height on this phone
const setTopbarHeight = () => document.documentElement.style.setProperty('--topbar-h', document.querySelector('.topbar').offsetHeight + 'px');
setTopbarHeight();
window.addEventListener('resize', setTopbarHeight);

route();
if (data && store.get(KEY_STORAGE)) scheduleSync(0); // fresh data on every app open
setInterval(() => {
  if (document.visibilityState === 'visible' && data && store.get(KEY_STORAGE) && !queueRunning) sync();
}, AUTO_SYNC_MS);

// ── near real time: a tiny check every 10 s while the app is on screen ──
// Apps Script adds 1 to a counter on every save (from either phone). When the number here
// is behind, something changed → run the normal sync, which redraws the list (never an open form).
let checking = false;
async function checkForChanges() {
  if (checking || syncing || queueRunning || stockWaiting() || document.visibilityState !== 'visible' || !data || !store.get(KEY_STORAGE)) return;
  checking = true;
  try {
    const r = await api('changes');
    if (r && typeof r.change === 'number' && r.change !== data.change) sync();
  } catch (e) { /* stays quiet; the next check or the 2-minute sync will catch up */ }
  finally { checking = false; }
}
setInterval(checkForChanges, CHANGE_CHECK_MS);
