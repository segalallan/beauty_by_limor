// Top bar (screen name, the eye that hides totals) and the side menu.
'use strict';

// the eye in the top bar hides the totals (all three) when showing the app to someone — remembered too
const $eye = document.getElementById('eyeBtn');
function applyHideTotals(on) {
  document.body.classList.toggle('hide-totals', on);
  $eye.setAttribute('aria-pressed', on);
  $eye.setAttribute('aria-label', on ? 'Show totals' : 'Hide totals');
}
applyHideTotals(store.get('bbl.hideTotals') === true);
$eye.onclick = () => { const on = !document.body.classList.contains('hide-totals'); store.set('bbl.hideTotals', on); applyHideTotals(on); };

// the top bar names the screen you're on (the BL mark stays as the brand)
const SCREENS = { today: 'Today', unpaid: 'Unpaid', prices: 'Prices', report: 'Report', settings: 'Settings', clients: 'Clients' };
function setScreenTitle(under) {
  const name = under.split('/')[0], day = name === 'day' ? under.slice(4) : '';
  document.getElementById('screenTitle').textContent = day ? dayTitle(day) : SCREENS[name] || 'Beauty by Limor';
  document.getElementById('screenSub').textContent = name === 'today'
    ? new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
    : day ? new Date(day + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  $eye.hidden = !['today', 'day', 'clients'].includes(name); // only screens with totals
  setTopbarHeight();
}

// ───────────── side menu: tap the logo (top left) to open or close it ─────────────
const $menuBtn = document.getElementById('menuBtn');
const $drawer = document.createElement('div');
$drawer.className = 'drawer-layer';
const DI = (d) => '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
$drawer.innerHTML =
  '<div class="drawer-catch"></div>' +
  '<nav class="drawer" id="drawer" aria-label="Menu">' +
  '<img src="icons/logo-full.svg" alt="Beauty by Limor" class="drawer-logo">' +
  '<a href="#clients" data-tab="clients">' + DI('<circle cx="9" cy="8" r="4"/><path d="M2 21c0-4 3-6.5 7-6.5s7 2.5 7 6.5"/><path d="M16 4.3a4 4 0 0 1 0 7.4M18.5 15c2.2.9 3.5 3 3.5 6"/>') + '<span>Clients</span></a>' +
  '<a href="#prices" data-tab="prices">' + DI('<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>') + '<span>Prices</span></a>' +
  '<a href="#report" data-tab="report">' + DI('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>') + '<span>Report</span></a>' +
  '<a href="#settings" data-tab="settings">' + DI('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>') + '<span>Settings</span></a>' +
  '</nav>';
document.body.appendChild($drawer);
function openDrawer() {
  if (sheet.open) return; // a client is open: close it first
  $drawer.classList.add('open');
  $menuBtn.setAttribute('aria-expanded', 'true');
}
function closeDrawer() {
  $drawer.classList.remove('open');
  $menuBtn.setAttribute('aria-expanded', 'false');
}
$menuBtn.onclick = () => { if ($drawer.classList.contains('open')) closeDrawer(); else openDrawer(); };
$drawer.querySelector('.drawer-catch').onclick = closeDrawer;
// tapping the screen you're already on just closes the menu
$drawer.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => { if (location.hash.split('/')[0] === a.getAttribute('href')) closeDrawer(); }));
// drag the menu to the left to close it
(function dragDrawer() {
  const nav = $drawer.querySelector('.drawer');
  let sx = null, dx = 0;
  nav.addEventListener('pointerdown', (e) => { sx = e.clientX; dx = 0; });
  nav.addEventListener('pointermove', (e) => {
    if (sx === null) return;
    dx = Math.min(0, e.clientX - sx);
    if (dx < -8) { nav.style.transition = 'none'; nav.style.transform = 'translateX(' + dx + 'px)'; }
  });
  const end = () => {
    if (sx === null) return;
    sx = null; nav.style.transition = ''; nav.style.transform = '';
    if (dx < -60) closeDrawer();
  };
  nav.addEventListener('pointerup', end);
  nav.addEventListener('pointercancel', end);
})();
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });
