# Beauty by Limor: code map

Back-office app for the salon's staff. Plain JavaScript, no framework and no build step.
GitHub Pages serves the root of `main`, so **merging to `main` puts a change live**.
This repository is public: never add client names, keys, the Google scripts or the test data.

**Read this map, then only the files the change needs.** Find a function with
`grep -n "function name" js/*.js`. Don't read `styles.css` whole: `grep -n "/\*" styles.css` lists its sections.

## Where things are

| File | What it holds | Look here for |
|---|---|---|
| `js/core.js` | Constants, page elements, storage, Google call, formatting, cost rules, pop-ups | `data`, `state`, `store`, `api`, `esc`, `money`, `calcCost`, `finishVisit`, `openSheet`, `confirmSheet`, `toast` |
| `js/data.js` | Visits kept on the phone: today, unpaid, earlier days, client history | `findLocal`, `upsertLocal`, `removeLocal`, `loadDays`, `updateLookedUp`, `adjustMonth`, `adjustStockLocal` |
| `js/saving.js` | Background save queue, progress strip, refreshing from Google | `enqueue`, `runQueue`, `sync`, `scheduleSync`, `realId` |
| `js/cards.js` | The client card on every list; what counts as unpaid | `cardHtml`, `isUnpaid`, `receiptDone`, `visitHash` |
| `js/today.js` | Today and earlier days, totals, count-up | `renderToday`, `renderDay`, `countTo`, `dayNav` |
| `js/unpaid.js` | Unpaid screen, Create receipt | `renderUnpaid`, `needsReceipt`, `createReceipt` |
| `js/swipe.js` | Swipe left to set a service and pay, right to delete; Undo bar | `bindSwipePay`, `quickPayInFull`, `quickServiceAndPay`, `deleteVisitNow`, `showUndo` |
| `js/clients.js` | Client search, one page per client | `findClients`, `renderClients`, `showClient` |
| `js/report.js` | Month report, and the clients behind a line | `renderReport`, `drawReport`, `reportShare`, `showReportLine` |
| `js/prices.js` | Prices screen: services, products, stock | `renderPrices`, `editProduct`, `editPrice`, `stepStock` |
| `js/visit-form.js` | Add or edit a visit: every field, payments, saving. The largest file, almost all in `drawVisitForm` | `renderVisit`, `drawVisitForm`, `blankVisit` |
| `js/visit-sheet.js` | The pop-up around the visit form: open, close, drag, the list behind | `showSheet`, `hideSheet`, `refreshUnderlay` |
| `js/payment-methods.js` | Method tiles and icons, a client's usual method | `methodTiles`, `usualMethod`, `methodKey` |
| `js/settings.js` | Settings screen, kept per phone | `renderSettings`, `settingsList` |
| `js/menu.js` | Top bar title, eye that hides totals, side menu | `setScreenTitle`, `SCREENS`, `openDrawer` |
| `js/login.js`, `js/celebrate.js`, `js/notifications.js` | Sign-in, ₪1,000-day streamers, OneSignal | `renderLogin`, `celebrate`, `initPush` |
| `js/start.js` | Which screen to show, and what runs when the app opens | `route`, `checkForChanges` |
| `index.html`, `sw.js`, `config.js` | Page shell, offline copy, address of the Google script | |

## How it works

- Screens draw at once from `data` on the phone and never wait for Google. A save updates the screen first,
  then goes into the queue in `js/saving.js`; a failed save shows an error and reloads the real data.
- The backend is a Google Apps Script on the salon's Google Sheet, called with `api(action, payload)`.
  It isn't in this repository. Rules marked "same as Code.gs" (cost, unpaid, report shares) must change in both places.
- Client names are free text, often Hebrew: always `esc()` them and use `dir="auto"` / `<bdi>`.

## Rules for a change

- All files share one scope, so a name may be declared only once across `js/`. Code that runs while loading can only
  use files listed before it in `index.html`. `core.js` stays first and `start.js` last.
- A new file must be added to both `index.html` and the list in `sw.js`.
- **Every release: raise the number in `CACHE` in `sw.js`**, or phones won't switch to the new version cleanly.
- A new screen also needs its name in `route()` (`js/start.js`) and `SCREENS` (`js/menu.js`).
- Keep this map up to date when files or main functions move.
