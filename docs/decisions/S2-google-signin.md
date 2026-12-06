# S2: Google sign-in

**Result: pass for Google on Windows. Decision: ship a standard Chromium user agent.**

## Evidence (2026-10-22, Windows 11, Electron 45.0.0)

- Electron's default user agent is
  `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ChordDev/0.0.0 Chrome/156.0.8078.48 Electron/45.0.0 Safari/537.36`.
  It names both the app and Electron. `navigator.userAgentData.brands` lists only `Not:A-Brand` and `Chromium`.
- **Automated probe, fresh profile:** Google refused with "Couldn't sign you in. This browser or app may not be secure."
  - The probe drives Chord through Playwright, which attaches a DevTools debugger. Google flags automated browsers.
  - The manual results below show that automation, not Electron, triggered the block.
- **Manual sign-in by the project owner, fresh profiles:** succeeded with **both** user agents:
  - A: Electron's default.
  - B: the default minus the `Electron/…` and app-name tokens.

## Decision

Ship B: the standard Chromium user agent, the same format other Chromium browsers send (`src/main/user-agent.ts`).

- **Why, when A also works for Google:** some sites sniff "Electron" and serve degraded or blocked pages, and the extra tokens buy nothing.
- **This is not impersonation:**
  - The string is Chromium's own format.
  - Client-hint brands still say `Chromium`, not `Google Chrome`.
- An E2E test asserts that pages see no `Electron/` or `Chord` token.
- Development builds can compare against Electron's default with `CHORD_UA=electron`.

## Update, 2026-10-24: refused again, and the cause

The maintainer's hand sign-in failed with the same message. In Chord, `window.chrome` is an empty object, while every Chromium browser fills it (`app`, `csi`, `loadTimes`). Another project on Electron 45 isolated each difference at Google's first sign-in step ([opencx-labs/catamorphic#260](https://github.com/opencx-labs/catamorphic/pull/260)). Only `chrome.app` turned a refusal into admission, 5 of 5; client hints on page loads, a Firefox user agent, `chrome.csi` and `chrome.loadTimes` didn't. Chord now gives pages Chromium's `chrome.app` (ARCHITECTURE.md §9, Page compatibility), and the maintainer's hand sign-in on Windows then worked (2026-10-24). Google's check changes over time, which is why the hand sign-in above passed two days earlier. Measured in Chord on Linux: page loads carry no `Sec-CH-UA` headers (subresources do), a known Electron gap, which on the evidence above isn't what Google checks.

## Update, 2026-12-05: refused again, with `chrome.app`; sign-in pages name Chord

Packaged 0.19.0 on Windows was refused again ("This browser or app may not be secure") for a consumer account, while a Workspace account still signed in. Another Electron 45 browser A/B-tested the user agent alone on the same build and profile ([freedom-browser#1326](https://github.com/solardev-xyz/freedom-browser/issues/1326)): a plain `Chrome/156.0.0.0` user agent was refused, and Electron's default, which names the app and Electron, signed in. Their reading, not proven: a plain Chrome user agent is held to being Google Chrome, and its client hints say only `Chromium`.

**Decision:** Google's sign-in pages (`accounts.google.com`) get Electron's own user agent (`… Chord/<version> Chrome/<full version> Electron/<version> Safari/537.36`), the one Freedom measured passing. Every other page keeps B. This is D15's per-host override. Client hints, brands and `chrome.app` are unchanged, and nothing claims to be Google Chrome.

**How** (`src/main/google-sign-in-agent.ts`): per page, with `webContents.setUserAgent`, so the request header and `navigator.userAgent` come from one value. Not a session's `webRequest`, which would turn extensions' own off (`requests.ts`).
- The agent is switched as a main-frame navigation starts. That is the one moment Chromium takes a new one without reloading the page.
- A navigation's first request is built before that. So a start into a sign-in page is started again, once, with the agent, and a redirect into one is called off and started the same way.
- Leaving, the next start goes back to B. That start's first request still carries the sign-in agent.
- A redirect out (the sign-in's own hops, then the address it continues to) keeps the sign-in agent until the page's next start, so those hops are never restarted.

**Status:** untested by hand. A Windows test build waits for the maintainer's check: a fresh consumer sign-in in a private window, and a fresh Workspace sign-in.

## Still to check (by hand, once M1.1 adds an address bar)

- Google on macOS and Linux.
- Microsoft, Apple, and GitHub sign-in.
- A Cloudflare Turnstile page. Electron sends no `Sec-CH-UA` headers on navigations (Electron PR #53519), which bot checks may notice.
- Automated tests must never be used to judge sign-in. Google blocks them by design.
