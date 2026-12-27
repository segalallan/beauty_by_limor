// Phone notifications (OneSignal).
'use strict';

// ───────────── notifications (OneSignal) ─────────────
// the on/off switch lives in Settings (side menu)
let pushStarted = false, pushReady = false, pushError = '';

function pushOn() {
  try { return !!(pushReady && window.OneSignal && window.OneSignal.User.PushSubscription.optedIn); } catch (e) { return false; }
}
const pushAvailable = () => pushStarted;
function updateBell() {
  if (state.route === 'settings' && !$modalRoot.children.length) renderSettings();
}
function initPush() {
  const appId = data && data.ref && data.ref.push && data.ref.push.appId;
  if (!appId || pushStarted) return;
  // iPhone: only a web app opened from the Home Screen can get notifications
  if (!('serviceWorker' in navigator) || !('Notification' in window)) return;
  pushStarted = true;
  const base = location.pathname.replace(/[^/]*$/, ''); // e.g. /beauty-app/ on GitHub Pages
  window.OneSignalDeferred = window.OneSignalDeferred || [];
  window.OneSignalDeferred.push(async (OneSignal) => {
    try {
      await OneSignal.init({
        appId,
        serviceWorkerPath: base.slice(1) + 'push/onesignal/OneSignalSDKWorker.js',
        serviceWorkerParam: { scope: base + 'push/onesignal/' },
        welcomeNotification: { disable: true } // no "Thanks for subscribing" message (it can't use the BL badge)
      });
      pushReady = true;
      // each phone is known by its person (Avi / Limor), so Apps Script can notify both
      if (data.ref.user) await OneSignal.login(String(data.ref.user));
      OneSignal.User.PushSubscription.addEventListener('change', updateBell);
      updateBell();
    } catch (e) {
      pushError = 'OneSignal could not start: ' + ((e && e.message) || e);
      console.error(pushError, e);
    }
  });
  const sdk = document.createElement('script');
  sdk.src = 'https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.page.js';
  sdk.defer = true;
  sdk.onerror = () => { pushError = "Couldn't reach OneSignal. An ad blocker or Private DNS setting on this phone may be blocking it."; };
  document.head.appendChild(sdk);
  // still nothing after 20 s: say so instead of 'loading' forever
  setTimeout(() => { if (!pushReady && !pushError) pushError = 'OneSignal is taking too long to start (20 s). Check the internet connection, then close and reopen the app.'; }, 20000);
}
async function togglePush() {
  if (!pushReady) { toast(pushError || 'Notifications are still loading, try again in a moment', !!pushError); return; }
  const OS = window.OneSignal;
  try {
    if (pushOn()) {
      await OS.User.PushSubscription.optOut();
      toast('Notifications off');
    } else {
      await OS.Notifications.requestPermission();
      if (OS.Notifications.permission) {
        await OS.User.PushSubscription.optIn();
        toast("Notifications on: you'll hear when a product runs out");
      } else {
        toast("Notifications are blocked. Allow them for this app in the phone's Settings.", true);
      }
    }
  } catch (e) {
    toast('Could not change notifications: ' + e.message, true);
  }
  updateBell();
};
