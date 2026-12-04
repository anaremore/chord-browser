/**
 * What each permission an extension can name means in Chord (S24, the words). The names are Chromium's and Electron's
 * (`extension-permission-names.json`, made by scripts/dev/extension-permission-names.mjs), and a test fails for one that isn't here. Which of them do
 * anything was measured in Chord: an extension with each one alone, and what it then had or could do.
 *
 * - A line: what's said of it.
 * - `quiet`: it works, and there's nothing to say of it by itself.
 * - `nothing`: it does nothing in Chord yet. It isn't shown or agreed to, so the day it works, it's asked for.
 */
import type { AccessIcon } from './extension-access';

export interface PermissionLine {
  icon: AccessIcon;
  text: string;
  detail?: string;
  lot: boolean;
  /** Access to every site gives this anyway. */
  withEverySite?: true;
}
export type Meaning = PermissionLine | 'quiet' | 'nothing' | 'unknown';

const ADDRESSES: PermissionLine = { icon: 'tab', text: 'See every page you open', lot: false, withEverySite: true };

const each = (names: string, meaning: Meaning): Record<string, Meaning> => Object.fromEntries(names.split(' ').map((name) => [name, meaning]));

/** Those Chromium never takes as optional (`kFlagCannotBeOptional`, Chromium 156), of the ones it has in Chord. */
export const NEVER_OPTIONAL: ReadonlySet<string> = new Set(
  'debugger declarativeNetRequest devtools experimental fontSettings geolocation proxy transientBackground tts ttsEngine unlimitedStorage vpnProvider webAuthenticationProxy'.split(' '),
);

export const NAMES: Readonly<Record<string, Meaning>> = {
  cookies: { icon: 'sign-in', text: 'Use your sign-ins', detail: 'The cookies that keep you signed in to sites', lot: true },
  nativeMessaging: { icon: 'app', text: 'Work with apps on this computer', lot: true },
  // It lists them. Turning one off, or removing it, does nothing here.
  management: { icon: 'extension', text: 'See your other extensions', lot: false },
  notifications: { icon: 'bell', text: 'Show notifications', lot: false },
  tabs: ADDRESSES,
  webNavigation: ADDRESSES,
  // Chord's extensions are unpacked ones to Electron, so it also has `onRuleMatchedDebug`: the address of all a tab loads, with a rule for everything (measured).
  // More than `tabs`: not only the pages.
  declarativeNetRequestFeedback: { icon: 'tab', text: 'See the address of everything your pages load', lot: false, withEverySite: true },
  declarativeNetRequest: { icon: 'block', text: 'Block pages, or parts of them, on any site', lot: false, withEverySite: true },
  'system.storage': { icon: 'drive', text: 'See the drives you connect, and eject them', lot: false },
  // With a site it can run scripts there, and without one nothing: the site's own line says it.
  ...each('scripting webRequest webRequestBlocking webRequestAuthProvider declarativeNetRequestWithHostAccess', 'quiet'),
  // The tab you click it on, its address and title, until it goes elsewhere (#743).
  ...each('activeTab', 'quiet'),
  // Copying works without it.
  clipboardWrite: 'quiet',
  ...each('alarms contextMenus dns idle offscreen power publicSuffix runtime storage unlimitedStorage system.cpu system.display system.memory system.network', 'quiet'),
  // Their APIs are there, and refuse: pasting with or without `clipboardRead`, and Electron lets no extension set a proxy.
  ...each('clipboardRead proxy', 'nothing'),
  ...each(
    'accessibilityFeatures.modify accessibilityFeatures.read app.window.alpha app.window.ime audio audioCapture background bluetoothPrivate bookmarks browsingData contentSettings debugger declarativeContent declarativeWebRequest desktopCapture devtools downloads downloads.open downloads.shelf downloads.ui experimental experimentalAiData externally_connectable.all_urls favicon feedbackPrivate fileSystem fileSystem.write fontSettings gcm geolocation hid history identity identity.email metricsPrivate networking.onc networkingPrivate odfsConfigPrivate omnibox.directInput pageCapture pdfViewerPrivate plugin printerProvider privacy readingList resourcesPrivate search sessions sidePanel tabCapture tabGroups topSites transientBackground tts ttsEngine u2fDevices usbDevices userScripts videoCapture virtualKeyboardPrivate vpnProvider webAuthenticationProxy',
    'nothing',
  ),
};
