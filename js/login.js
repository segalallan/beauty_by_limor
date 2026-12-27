// Sign-in screen and signing out.
'use strict';

// ───────────── login ─────────────
function logout() {
  store.del(KEY_STORAGE);
  store.del(DATA_STORAGE);
  store.del(CLIENTS_STORAGE);
  data = null; clientList = null;
  [dayVisits, clientVisits, monthVisits].forEach((m) => Object.keys(m).forEach((k) => { delete m[k]; }));
  renderLogin();
}

function renderLogin(message) {
  state.route = 'login';
  document.body.classList.add('login-open');
  $view.innerHTML =
    '<div class="login">' +
    '<img src="icons/logo-full.svg" alt="Beauty by Limor">' +
    '<p>Enter your personal access key to continue.</p>' +
    '<input class="input" id="keyInput" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Access key">' +
    '<button class="btn" id="loginBtn">Sign in</button>' +
    (message ? '<div class="error-text">' + esc(message) + '</div>' : '') +
    '</div>';
  const input = document.getElementById('keyInput');
  const btn = document.getElementById('loginBtn');
  const go = async () => {
    const key = input.value.trim();
    if (!key) return;
    btn.disabled = true; btn.textContent = 'Checking…';
    store.set(KEY_STORAGE, key);
    try {
      const d = await api('sync');
      data = { ref: d.ref, today: d.today, unpaid: d.unpaid, change: d.change, syncedAt: Date.now() };
      persist();
      document.body.classList.remove('login-open');
      lookAhead();
      if (location.hash === '#today') route(); else location.hash = '#today';
    } catch (e) {
      store.del(KEY_STORAGE);
      renderLogin(e.message);
    }
  };
  btn.onclick = go;
  input.onkeydown = (e) => { if (e.key === 'Enter') go(); };
}
