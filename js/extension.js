// Extra behaviour when the app runs as a Chrome side panel (see manifest.json).
//  - "Scan this tab" button: screenshots the visible tab and opens the scanner.
//  - Fair-play guard: while the active tab is a chess.com / lichess game or
//    puzzle page, the panel is covered, analysis stops and scans are refused.

import { blockedReason } from './live-guard.js';

export const isExtension = !!globalThis.chrome?.tabs?.captureVisibleTab;

/**
 * @param {{ scan: (blob: Blob) => void, pause: () => void, resume: () => void }} app
 */
export async function initExtension(app) {
  const $ = (id) => document.getElementById(id);
  document.documentElement.classList.add('in-extension');
  const { id: windowId } = await chrome.windows.getCurrent();

  const activeTab = async () => (await chrome.tabs.query({ active: true, windowId }))[0];

  let blocked = null;
  async function update() {
    const tab = await activeTab();
    const reason = tab?.url ? blockedReason(tab.url) : null;
    if (reason === blocked) return;
    blocked = reason;
    $('ext-paused').hidden = !reason;
    $('ext-paused-reason').textContent = reason ?? '';
    if (reason) {
      document.getElementById('scan-dialog').close();
      app.pause();
    } else app.resume();
  }

  chrome.tabs.onActivated.addListener((info) => info.windowId === windowId && update());
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => tab.active && tab.windowId === windowId && change.url && update());
  await update();

  $('scan-tab').hidden = false;
  $('scan-pick').classList.remove('primary');
  $('scan-tab').addEventListener('click', async () => {
    await update();
    if (blocked) return;
    try {
      const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
      app.scan(await (await fetch(dataUrl)).blob());
    } catch (e) {
      alert(`Couldn't capture this tab: ${e.message}\n(Chrome doesn't allow capturing its own pages, such as chrome:// or the Web Store.)`);
    }
  });

  // checked before every scan, including pasted or dropped images
  return async () => {
    await update();
    return !blocked;
  };
}
