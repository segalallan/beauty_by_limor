// Clients screen: search, and one page per client.
'use strict';

// ───────────── clients: search, and one page per client ─────────────
/** Clients whose name (or a word in it) starts with q come first, then names that contain it; recent clients first. */
function findClients(q, limit) {
  const k = methodKey(q), out = [];
  ((clientList && clientList.list) || []).forEach((c) => {
    const n = methodKey(c[0]);
    const rank = n.startsWith(k) ? 0 : (' ' + n).includes(' ' + k) ? 1 : n.includes(k) ? 2 : -1;
    if (rank >= 0) out.push([rank, c]);
  });
  out.sort((a, b) => a[0] - b[0] || (a[1][2] > b[1][2] ? -1 : a[1][2] < b[1][2] ? 1 : 0));
  return { total: out.length, list: out.slice(0, limit).map((x) => x[1]) };
}
const clientSub = (c) => [plural(c[1], 'visit'), c[2] ? 'last ' + dateLabel(c[2]) : '', c[3] ? 'usually ' + c[3] : ''].filter(Boolean).join(' · ');
// "3 Dec", with the year when it isn't this year
const dateLabel = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', Object.assign({ day: 'numeric', month: 'short' }, iso.slice(0, 4) === localToday().slice(0, 4) ? {} : { year: 'numeric' }));

let clientQuery = '';
function renderClients() {
  $view.innerHTML = '<div class="prod-search cl-search"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>' +
    '<input type="search" id="clSearch" dir="auto" placeholder="Search clients" autocomplete="off" value="' + esc(clientQuery) + '"></div><div id="clList"></div>';
  const input = document.getElementById('clSearch');
  const draw = (error) => {
    const box = document.getElementById('clList');
    if (!box) return;
    if (!clientList) {
      box.innerHTML = error ? '<div class="empty">' + esc(error) + '</div>' : skeleton(6);
      return;
    }
    const r = findClients(clientQuery, 50);
    box.innerHTML = r.list.length
      ? '<div class="cards">' + r.list.map((c) => '<button type="button" class="card" data-client="' + esc(c[0]) + '"><div class="avatar none">' + esc(initials(c[0])) + '</div>' +
          '<div class="card-main"><div class="card-name"><bdi>' + esc(c[0]) + '</bdi></div><div class="card-sub">' + esc(clientSub(c)) + '</div></div></button>').join('') + '</div>' +
        (r.total > r.list.length ? '<p class="hint cl-more">Showing 50 of ' + r.total + '. Type a name to find the others.</p>' : '')
      : '<div class="empty">No client with this name.</div>';
    box.querySelectorAll('[data-client]').forEach((b) => { b.onclick = () => { location.hash = '#clients/' + encodeURIComponent(b.dataset.client); }; });
  };
  input.oninput = () => { clientQuery = input.value; draw(); };
  state.clientsLoaded = draw;
  draw();
  if (clientsStale()) loadDays(localToday());
}

/**
 * One client's page: what they usually have, how they pay, what they owe, and every visit.
 * onClose: after ✕ or a tap outside. onVisit(id): a past visit was tapped.
 */
function showClient(name, onClose, onVisit) {
  const key = methodKey(name);
  const wrap = document.createElement('div');
  wrap.className = 'backdrop';
  wrap.innerHTML = '<div class="sheet client-page" role="dialog" aria-modal="true" aria-label="Client"></div>';
  const box = wrap.firstChild;
  let error = '';
  wrap.addEventListener('click', (e) => { if (e.target === wrap || e.target.closest('.close-btn')) onClose(); });
  const draw = () => {
    const c = clientVisits[key], info = clientInfo(name);
    const visits = c && c.visits;
    const first = visits && visits.length ? visits[visits.length - 1].date : '';
    const usual = (c && c.usual) || (info && info.usual);
    const method = ((data.ref && data.ref.lastMethods) || {})[key];
    const fact = (label, value, cls) => value ? '<div class="cl-fact"><span>' + label + '</span><b' + (cls ? ' class="' + cls + '"' : '') + '><bdi>' + esc(value) + '</bdi></b></div>' : '';
    // the same rule as the Unpaid list
    const owes = visits ? visits.filter((v) => v.cost > 0 && isUnpaid(v) && (!v.rowNumber || v.rowNumber >= UNPAID_FROM_ROW)).reduce((t, v) => t + Math.max(v.balance, 0), 0) : 0;
    const at = box.scrollTop;
    box.innerHTML =
      '<div class="cl-head"><div><h2><bdi>' + esc((info && info.name) || name) + '</bdi></h2><p>' +
      (visits || info ? esc(plural(visits ? visits.length : info.visits, 'visit')) + (first ? ' since ' + esc(dateLabel(first)) : '') : '') + '</p></div>' +
      '<button type="button" class="close-btn" aria-label="Close"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>' +
      '<div class="cl-facts">' + fact('Usual service', usual) + fact('Last paid with', method) +
      fact('Spent in total', visits && visits.length ? money(visits.reduce((t, v) => t + v.cost, 0)) : '', 'cl-money') + fact('Owes', owes > 0 ? money(owes) : '', 'owes') + '</div>' +
      (visits
        ? '<div class="section-title">Visits</div><div class="group cl-visits">' + visits.map((v) => {
            const unpaid = v.cost > 0 && v.status !== 'Paid';
            return '<button type="button" class="cl-visit"' + (v.id ? ' data-visit="' + esc(v.id) + '"' : ' disabled') + '>' +
              '<span class="cl-date">' + esc(v.date ? dateLabel(v.date) : 'No date') + '</span>' +
              '<span class="cl-what"><b>' + esc(v.services.join(', ') || (v.cost > 0 ? 'No service listed' : 'No service yet')) + '</b>' +
              (v.products.length ? '<small dir="auto">' + esc(v.products.join(', ')) + '</small>' : '') +
              (v.notes ? '<small class="cl-note" dir="auto">' + esc(v.notes) + '</small>' : '') + '</span>' +
              '<span class="cl-amt' + (unpaid ? ' owes' : '') + '">' + (v.cost > 0 ? money(v.cost) : '—') + (unpaid ? '<small>' + money(v.balance) + ' left</small>' : '') + '</span></button>';
          }).join('') + '</div>'
        : error ? '<div class="empty">' + esc(error) + '</div>' : skeleton(3));
    box.scrollTop = at;
    box.querySelectorAll('[data-visit]').forEach((b) => { b.onclick = () => onVisit(b.dataset.visit); });
  };
  $modalRoot.appendChild(wrap);
  draw();
  const load = async () => {
    const gen = editGen;
    try {
      const r = await api('client', { name });
      if (gen !== editGen || saving()) { if (wrap.isConnected) setTimeout(load, 1500); return; }
      clientVisits[key] = { change: r.change, visits: r.visits, usual: r.usual };
    } catch (e) { error = oldScript(e); }
    if (wrap.isConnected) draw();
  };
  if (!clientVisits[key] || clientVisits[key].change < sheetChange()) load();
  return () => wrap.remove();
}
