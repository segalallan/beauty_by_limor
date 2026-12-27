// Settings screen (kept on this phone).
'use strict';

// ───────────── Settings (kept on this phone) ─────────────
const SETTINGS_STORAGE = 'bbl.settings.v1';
let settings = store.get(SETTINGS_STORAGE) || {};
// services that can be paid with one tap: a fixed price above ₪0 (not Products, Fix, or typed amounts)
const quickServiceChoices = () => ((data.ref && data.ref.prices) || [])
  .filter((p) => Number(p.price) > 0 && p.service !== 'Products' && p.service !== 'Fix').map((p) => p.service);
const methodChoices = () => (data.ref && data.ref.methods) || [];
function defaultMethods(...tests) {
  const ms = methodChoices(), out = [];
  tests.forEach((t) => { const m = ms.find((x) => !out.includes(x) && t(String(x).toLowerCase())); if (m) out.push(m); });
  return out;
}
function settingsDefaults(key) {
  if (key === 'todayServices') return quickServiceChoices().slice(0, 3);
  if (key === 'todayMethods') return defaultMethods((x) => x.includes('cash'), (x) => x.includes('bit') && x.includes('limor'), (x) => x.includes('paybox'));
  // Unpaid: the same three as before Settings existed
  return defaultMethods((x) => x.includes('bit') && x.includes('limor'), (x) => x.includes('paybox'), (x) => x.includes('bank') || x.includes('transfer'));
}
/** The chosen 3 (in the order picked), leaving out any that were renamed or removed in the sheet. */
function settingsList(key) {
  const valid = key === 'todayServices' ? quickServiceChoices() : methodChoices();
  const list = Array.isArray(settings[key]) ? settings[key] : settingsDefaults(key);
  return list.filter((x) => valid.includes(x)).slice(0, 3);
}

function renderSettings() {
  const pick = (key, title, hint, choices, icons) => {
    const chosen = settingsList(key);
    return '<div class="section-title">' + esc(title) + '</div>' +
      '<div class="group set-group"><p class="set-hint">' + esc(hint) + ' <b class="set-count">' + chosen.length + ' of 3</b></p>' +
      '<div class="chips set-chips" data-key="' + key + '">' +
      choices.map((c) => {
        const n = chosen.indexOf(c);
        return '<button type="button" class="chip' + (n >= 0 ? ' on' : '') + '" data-v="' + esc(c) + '" aria-pressed="' + (n >= 0) + '">' +
          (n >= 0 ? '<i class="set-n">' + (n + 1) + '</i>' : '') + (icons ? methodIcon(c) : '') + '<span dir="auto">' + esc(c) + '</span>' +
          (key === 'todayServices' ? '<small>' + esc(money(priceOf(c))) + '</small>' : '') + '</button>';
      }).join('') + '</div></div>';
  };
  const pushState = !pushAvailable() ? 'Not set up' : pushOn() ? 'On' : 'Off';
  $view.innerHTML =
    '<div class="section-title">Notifications</div>' +
    '<div class="group set-group"><button type="button" class="set-row" id="pushToggle" role="switch" aria-checked="' + pushOn() + '"' + (pushAvailable() ? '' : ' disabled') + '>' +
    '<span><b>Notifications on this phone</b><small>' + (pushAvailable() ? 'Out of stock and receipt problems' : "Notifications aren't set up in the Google script") + '</small></span>' +
    '<span class="switch' + (pushOn() ? ' on' : '') + '" aria-hidden="true"><i></i></span><span class="sr-only">' + pushState + '</span></button></div>' +
    pick('todayServices', 'Today: swipe services', 'Swipe a client with no service yet to see these. Tap in the order you want them.', quickServiceChoices(), false) +
    pick('todayMethods', 'Today: swipe payment methods', 'Shown after you tap a service, or right away when the client already has one.', methodChoices(), true) +
    pick('unpaidMethods', 'Unpaid: swipe payment methods', 'Shown when you swipe a card on Unpaid.', methodChoices(), true) +
    '<p class="set-foot">Settings are saved on this phone.</p>';
  $view.querySelectorAll('.set-chips').forEach((box) => {
    const key = box.dataset.key;
    box.querySelectorAll('.chip').forEach((c) => {
      c.onclick = () => {
        const list = settingsList(key);
        const v = c.dataset.v, at = list.indexOf(v);
        if (at >= 0) list.splice(at, 1);
        else if (list.length >= 3) { toast('3 already chosen: tap one to remove it first', true); return; }
        else list.push(v);
        settings[key] = list; store.set(SETTINGS_STORAGE, settings);
        renderSettings();
      };
    });
  });
  const t = document.getElementById('pushToggle');
  if (t) t.onclick = async () => { await togglePush(); if (state.route === 'settings') renderSettings(); };
}
