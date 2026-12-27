// Sending saves to Google in the background, the progress strip, and the sync that refreshes the data.
'use strict';

// ───────────── background save queue ─────────────
const queue = [];
const idMap = {}; // temporary id → real id from Google
const realId = (id) => idMap[id] || id;
let queueRunning = false;

// the ↻ icon spins only while changes are being written (or when you tap it yourself)
let manualSync = false;
function setBusy() {
  $refresh.classList.toggle('spinning', queueRunning || manualSync);
}

// ── progress strip: shows each save going through its stages ──
const $status = document.createElement('div');
$status.className = 'save-status';
$status.setAttribute('role', 'status');
$status.innerHTML = '<div class="save-status-text"></div><div class="save-status-bar"><span></span></div>';
document.querySelector(".topbar").appendChild($status); // lives in the top bar, so it never covers the daily total
let statusTimer = null, stageTimer = null, opsDone = 0;

function showStage(text, progress, kind) {
  clearTimeout(statusTimer);
  $status.querySelector('.save-status-text').innerHTML = text;
  $status.querySelector('.save-status-bar span').style.width = progress + '%';
  $status.className = 'save-status show' + (kind ? ' ' + kind : '');
}

function hideStatus(delay) {
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { $status.className = 'save-status'; }, delay);
}

// goes up with every change made on this phone; a sync that started before a change is out of date
let editGen = 0;
// Saves made by one tap (e.g. "new client" + "payment") share a group and go to Google in ONE request.
let tapGroup = 0, groupOpen = false;
function enqueue(op) {
  editGen++;
  if (!groupOpen) { groupOpen = true; tapGroup++; }
  op.group = tapGroup;
  queue.push(op);
  // start once this tap has queued all its saves
  Promise.resolve().then(() => { groupOpen = false; runQueue(); });
}

// our own save moved the change counter by exactly one: nothing new from the other phone, no full sync needed
function noteOwnChange() {
  const c = api.lastChange;
  if (typeof c === 'number' && data && typeof data.change === 'number' && c === data.change + 1) { lookedUpIsCurrent(data.change, c); data.change = c; persist(); }
}

// The first op in the queue plus the ops queued by the same tap right after it (at most 10)
function nextGroup() {
  const g = [queue[0]];
  while (g.length < queue.length && g.length < 10 && queue[g.length].group === queue[0].group) g.push(queue[g.length]);
  return g;
}

// sends several saves as one "batch" request; a new client's temporary id is swapped for the real one by Google
let batchUnsupported = false; // the Google script hasn't been updated yet: send one by one
async function sendGroup(ops) {
  if (!batchUnsupported) {
    const body = ops.map((op) => {
      const x = Object.assign({ action: op.action }, op.payload());
      if (op.action === 'saveVisit' && op.visitKey && String(op.visitKey).indexOf('tmp-') === 0 && !idMap[op.visitKey]) x.tempKey = op.visitKey;
      return x;
    });
    try {
      return await api('batch', { ops: body }); // { results: [...], error? }
    } catch (e) {
      if (!/Unknown action: batch/.test(e.message)) throw e;
      batchUnsupported = true;
    }
  }
  // one by one (old script): each payload is built after the save before it, so new ids are known
  const results = [];
  for (const op of ops) {
    try {
      const result = await api(op.action, op.payload());
      results.push(result);
      if (op.action === 'saveVisit' && result && result.id && String(op.visitKey).indexOf('tmp-') === 0) idMap[op.visitKey] = result.id;
    } catch (e) { return { results, error: e.message }; }
  }
  return { results };
}

async function runQueue() {
  if (queueRunning) return;
  queueRunning = true; setBusy();
  opsDone = 0;
  while (queue.length) {
    const ops = queue.length > 1 ? nextGroup() : [queue[0]];
    const op = ops[0];
    const total = opsDone + queue.length;
    const counter = total > 1 ? ' <small>(' + (opsDone + 1) + (ops.length > 1 ? '–' + (opsDone + ops.length) : '') + ' of ' + total + ')</small>' : '';
    const label = esc(ops.length > 1 ? ops.map((o, i) => (o.label || 'Saving').replace(i ? /^Saving / : /^$/, '')).join(' + ') : (op.label || 'Saving'));
    // stage 1: request leaves the phone; stage 2: Google is writing to the sheet
    showStage('<b>' + label + '</b>' + counter + ' · Sending…', 15);
    clearTimeout(stageTimer);
    stageTimer = setTimeout(() => showStage('<b>' + label + '</b>' + counter + ' · Updating sheet…', 70), 600);
    try {
      if (ops.length === 1) {
        const result = await api(op.action, op.payload());
        clearTimeout(stageTimer);
        queue.shift();
        opsDone++;
        noteOwnChange();
        if (op.onOk) op.onOk(result, queue.some((q) => q.visitKey && q.visitKey === op.visitKey));
      } else {
        const r = await sendGroup(ops);
        clearTimeout(stageTimer);
        const results = (r && r.results) || [];
        // confirm each save that went through, in order (same as if they had been sent one by one)
        results.forEach((result) => {
          const done = queue.shift();
          opsDone++;
          if (done.onOk) done.onOk(result, queue.some((q) => q.visitKey && q.visitKey === done.visitKey));
        });
        if (r && r.error) throw new Error(r.error);
        noteOwnChange();
      }
      // stage 3: confirmed by Google
      showStage('<b>' + label + '</b>' + counter + ' · Saved ✓', 100, 'done');
    } catch (e) {
      clearTimeout(stageTimer);
      queue.length = 0;
      showStage('<b>Not saved</b> · ' + esc(e.message), 100, 'error');
      hideStatus(5000);
      toast('Not saved: ' + e.message, true);
      queueRunning = false; setBusy();
      scheduleSync(300); // reload the real data so the screen matches the sheet again
      return;
    }
  }
  queueRunning = false; setBusy();
  hideStatus(1200);
}

// ───────────── sync ─────────────
let syncing = false, syncTimer = null, lookedAhead = false;

function scheduleSync(ms) {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => sync(), ms || 0);
}

// once per app open, after the lists are in: get the last two weeks and the client names ready
function lookAhead() {
  if (lookedAhead) return;
  lookedAhead = true;
  setTimeout(() => loadDays(localToday()), 1200);
}

// Silent background check for changes made elsewhere (e.g. by the other phone).
async function sync(manual) {
  if (manual === true) { manualSync = true; setBusy(); }
  if (queueRunning || syncing) { if (!syncing && !queueRunning) scheduleSync(500); if (queueRunning) { manualSync = false; setBusy(); } return; }
  syncing = true;
  const genAtStart = editGen;
  try {
    const d = await api('sync');
    // Something was saved on this phone while this sync was on its way: its answer is from before
    // that save and would wipe it off the screen. Drop it; the 10-second check fetches fresh data.
    if (queueRunning || queue.length || stockWaiting() || editGen !== genAtStart) return;
    data = { ref: d.ref, today: d.today, unpaid: d.unpaid, change: d.change, syncedAt: Date.now() };
    persist();
    // refresh the visible list (never a form, so typed text is never lost)
    if (!$modalRoot.children.length) {
      if (state.route === 'today') renderToday();
      else if (state.route === 'unpaid') renderUnpaid();
      else if (state.route === 'prices') renderPrices();
      else if (state.route === 'settings') renderSettings();
      else if (state.route === 'day') renderDay(state.day);
    }
    lookAhead();
  } catch (e) {
    // background checks stay quiet; show the error only if you tapped ↻ or today's list can't load
    if (manual === true || (state.route === 'today' && (!data.today || data.today.date !== localToday()))) toast(e.message, true);
  } finally {
    syncing = false; manualSync = false; setBusy();
  }
}

function applyToOpenForm(sv, visitKey) {
  if (state.form && realId(state.form.visitKey) === realId(visitKey)) state.form.apply(sv, visitKey);
  else upsertLocal(sv, visitKey);
}
