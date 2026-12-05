// Chord's test extension: counts runtime.onInstalled (Chord must send it exactly once per version),
// adds a context-menu item there as Chrome extensions do, and sets a badge.
chrome.runtime.onInstalled.addListener(async (details) => {
  const { installs = 0 } = await chrome.storage.local.get('installs');
  await chrome.storage.local.set({ installs: installs + 1, reason: details.reason });
  chrome.contextMenus.create({ id: 'chord-test', title: 'Chord test: “%s”', contexts: ['selection'] });
});

chrome.contextMenus.onClicked.addListener(async (info) => {
  await chrome.storage.local.set({ clicked: info.selectionText ?? '' });
});

chrome.action.setBadgeText({ text: '7' });

// Its button's icon, drawn here in the service worker as Tampermonkey draws its own: setIcon with imageData.
const step = (what) => console.log(`[#413] worker ${what} ${Date.now()}`); // measure, never merged
step('started');
const drawn = (side) => {
  step(`canvas ${side}`);
  const g = new OffscreenCanvas(side, side).getContext('2d');
  step(`context ${side}`);
  g.fillStyle = 'rgb(30, 160, 90)';
  g.fillRect(0, 0, side, side);
  return g.getImageData(0, 0, side, side);
};
// #413: how it went, said in its button's title when it fails (the shelf's error context shows it): a canvas the
// runner can't give, or a setIcon refused.
const iconFailed = (error) => chrome.action.setTitle({ title: `Chord Test (icon failed: ${String(error).slice(0, 120)})` });
try {
  step('drawing');
  chrome.action.setIcon({ imageData: { 16: drawn(16), 32: drawn(32) } }).then(() => step('setIcon done'), iconFailed);
  step('setIcon asked');
} catch (error) {
  iconFailed(error);
}
