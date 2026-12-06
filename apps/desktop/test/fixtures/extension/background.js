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

// #413: each step of drawing its icon, with its time, kept where the test reads it when the icon doesn't come. Each is
// with Chord as it's written, so a worker stuck midway has said how far it got.
const steps = [];
const step = (what) => {
  steps.push(`${Date.now()} ${what}`);
  chrome.storage.session.set({ iconSteps: steps }).catch(() => undefined);
};
step('started');

// Its button's icon, drawn here in the service worker as Tampermonkey draws its own: setIcon with imageData.
const drawn = (side) => {
  step(`canvas ${side}`);
  const g = new OffscreenCanvas(side, side).getContext('2d');
  g.fillStyle = 'rgb(30, 160, 90)';
  g.fillRect(0, 0, side, side);
  const pixels = g.getImageData(0, 0, side, side);
  step(`drawn ${side}`);
  return pixels;
};
// #413: how it went, said in its button's title when it fails (the shelf's error context shows it): a canvas the
// runner can't give, or a setIcon refused.
const iconFailed = (error) => chrome.action.setTitle({ title: `Chord Test (icon failed: ${String(error).slice(0, 120)})` });
try {
  chrome.action.setIcon({ imageData: { 16: drawn(16), 32: drawn(32) } }).then(() => step('setIcon answered'), (error) => {
    step(`setIcon refused: ${String(error).slice(0, 80)}`);
    iconFailed(error);
  });
  step('setIcon sent');
} catch (error) {
  step(`threw: ${String(error).slice(0, 80)}`);
  iconFailed(error);
}
