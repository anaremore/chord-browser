# S24: threat checklist

*For review before any code. Each row: what could go wrong, what stops it, and the test. "Measured" is in
[evidence.md](evidence.md). Everything else is a design, not built.*

**Who we defend against:** an extension you added that wants more than you'd give if you understood; one that was sold or taken
over, and updates; a website; an agent or the assistant acting in a page. **What they'd want:** a yes you didn't mean, a card that
says less than it gives, a yes that gives more than the card said, or one that can't be taken back.

**What a yes can't protect you from:** an extension you let read every site can read every site. The card has to say so.

## A. Who can make the card appear, and when

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| A1 | A website makes a card appear, or asks as an extension | Only an extension's own page or worker can ask. Who it is comes from the sender's origin or scope, as the browser process has it (`sender.ts`). A website's frame in an extension's page isn't it, nor is a content script | unit: the handler's rule; E2E: a website in the extension's page |
| A2 | It asks with nobody there: at launch, on a timer, in the night | A click or key of yours in its own page, or on its button or menu item, in the last 5 s. Heard by main from the input itself | unit; E2E: no click, a click 6 s ago, a click in another extension's page |
| A3 | The page says there was a click | Nothing the page sends counts. `navigator.userActivation` isn't read | unit |
| A4 | The assistant's or an agent's click counts as yours | The listener asks `isAgentInput`. And while the assistant's click sets things off in a tab of yours, every ask is refused | unit: the listener is in the invariants' list; E2E: an agent's click in an options page |
| A5 | One click, many cards | A click is used up by one ask. It's the extension's, not each page's, so two pages can't share one | sim |
| A6 | A click on a website shown in the extension's page counts for the extension | It does, as in Chrome: it can show you anything in its own page anyway | a stated limit |
| A7 | A click is kept for later: you press its button, and 4 s on it asks for something else | A stated limit: the card says what it asks, and who. 5 s is Chromium's own measure | none |
| A8 | It asks in a window it made, with no place for the card | The card is in the Chord window in front. If there's none, refused | E2E |
| A9 | It asks from a tab in the background | Only for a page that's on screen. A worker's ask needs a Chord window of that profile on screen | E2E |

## B. A yes you didn't mean

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| B1 | A click or Enter meant for the page lands on the card as it appears | Its buttons do nothing for the first 500 ms. It never takes the focus by itself, and Enter outside it isn't its | E2E: a click and Enter right as it comes |
| B2 | The popup is moved or sized under the pointer so that a double click lands on *Allow* | As B1, and the 500 ms start again if the card moves | E2E |
| B3 | The extension draws a card that looks like Chord's, or over it | The card is a view of Chord's own above the popup. A fake one gives nothing. The popup can't grow over it | E2E: the popup at its full size, the card on top |
| B4 | The page is fullscreen, and the card is missed or faked | It waits until that ends, or goes after its 5 minutes | E2E |
| B5 | Two asks, and *Allow* answers the other one | The card has an ID, and its exact list is kept in main. The renderer sends the ID and the choice, never a list | unit, sim |
| B6 | The page changes what it asked for after the card is up | The list is copied as it comes, and is what's written. Nothing is read from the page again | unit |
| B7 | The extension updates while the card is up, and the yes goes to another version | No update starts while its card is up, and no card while it updates. The yes names the version it was for | sim |
| B8 | Worn down: it asks at every click until you give in | One card for each click of yours, and none by itself. *Allow* isn't highlighted when it's a lot. If you keep pressing the same button, it keeps asking: you asked for that. Right-click its button to remove it | E2E: ten asks, one click |
| B9 | It holds its own features back until you allow everything | A stated limit, as in Chrome. The card says what *everything* is | none |

## C. The card says less than it gives

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| C1 | A pattern reads as one site to us and as another to Chromium (`https://good.example@evil.example/*`, a port, a tab inside, `*` in the middle) | Read into a scheme, a host and a path, then written out again from those. The card, the check and the manifest have that one text. Anything that doesn't come out the same is refused. After the load, the extension's own lists are compared with what was wanted | unit: a table from Chromium's own pattern tests; E2E: the same table loaded by Electron |
| C2 | Wide, but doesn't look it: `*://*.com/*`, `*://*.co.uk/*`, `https://*/*`, `*://*/wp-admin/*` | Endings come from the public suffix list. `https` alone is *every site*. A path is ignored, because Chromium gives the whole site | unit |
| C3 | Hidden in a long list: fifty small sites and one that matters | Anything that's a lot is its own line, first. *and 47 more* opens all of them. The whole list is always reachable | unit, E2E |
| C4 | A site's name that looks like another, with letters from another alphabet | The same name as the permission card's: the host as Chromium has it, so `xn--…`. A long one is cut in the middle, never at its end | unit |
| C5 | Asked for in parts, each small, until it's everything | Each card lists what's new. When the new part is most of what it has, the line says the whole. Settings shows it all together | unit |
| C6 | Sites that come in through `content_scripts`, not `host_permissions` | They count as the same (measured: they give `fetch` with your cookies) | unit |
| C7 | A permission our table doesn't know, in a later Electron | Said as unknown, by name, and it counts as a lot. A unit test fails on an Electron whose list has one | unit |
| C8 | One that does nothing today and works in a later Chord | It isn't agreed to. When the table says it works, it's *more*, and Chord asks | unit |
| C9 | Two small ones that are a lot together (`cookies` with one bank; `scripting` alone, then a site) | `cookies` is *Use your sign-ins*, with the sites it has. A permission with no meaning of its own gets it as a site is given, and the card for the site says *Read and change* | unit |
| C10 | The extension's name: long, with a line break, turned around, or written as a sentence (*Nothing. Press Allow*) | One line, cut to 45 characters, control and direction characters taken out, in its own direction, and in the name's style. The buttons don't contain it | unit, E2E |
| C11 | Its name or icon is a copy of a known extension's | *From the Chrome Web Store* opens its page there. Chord can't know which is the real one. A stated limit | none |
| C12 | `__MSG_name__` changes the name with the language | Adding: read from the package in Chord's language. After that: the loaded extension's | unit |

## D. A yes gives more than the card said

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| D1 | It asks for what its manifest doesn't list | Refused, with Chrome's error, before any card. Optional is read from its own manifest, kept apart, never from the one Chord wrote | unit, E2E |
| D2 | It asks for one site and gets all the optional ones | The manifest gets the patterns that were asked for, and no others (measured: another optional site is still refused) | E2E |
| D3 | A crash between the file and the record | Before each load the file is written again from the record. The record is written last, so it's only ever less | E2E: killed at each step |
| D4 | The folder is another profile's too (two profiles that differ only in case, #319, whose copy failed) | Nothing is written in a folder another extension uses. The answer is *no* | unit |
| D5 | The folder's manifest was changed by something else | Chord writes it whole at each load. A program that can change Chord's files can do worse: not defended against | unit |
| D6 | The kept manifest is missing or junk | Then what's optional isn't known. Every ask is refused, and what was allowed isn't put in, until the next update brings a new one | unit |
| D7 | It isn't loaded, or is another extension, after a yes | The old manifest is written back and loaded. The answer is *no* | E2E: a manifest that won't load |
| D8 | The hidden frame gives a page something it shouldn't have | It's the same extension, with the same origin. Only the extension's own top pages get it: never a website's page, a content script, a sandboxed page or another extension's page | E2E |
| D9 | The frame passes on calls that Chord's library guards | The library's own APIs aren't in the frame, and go to main as before, with the same checks | unit |
| D10 | `storage.session`, menus or what it listened for are kept for something other than this load | Only for a load that begins and ends in one function, by extension and load number. A removal or an update meanwhile clears them | sim |
| D11 | A page that stayed open from before a *Remove* goes on with the old rights | Chromium cuts off its calls as it's taken out (measured). Only then is it brought back, with what's left | E2E: `executeScript` and `fetch` from a page that was open |
| D12 | The proxy's or the ad blocker's wait is skipped for the moment it loads | The load goes through the host's own `load()`, which waits for the proxy. The ad blocker's wait is checked in slice 2 | unit |
| D13 | A yes for `*://` also works on `http`, where anyone on the network can be the site | The pattern asked for is what's given. When it covers `http`, the card says *also over connections that aren't secure* (new copy, for the mock) | unit |

## E. Taking it back

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| E1 | It's gone from Settings and still works | The same load, the other way. It's gone from the list only when the load is done. If the load fails, the extension is out, and its row says so | E2E |
| E2 | What it already put in a page stays | It does, until the page reloads, as in Chrome. Its calls are dead at once (measured) | E2E |
| E3 | A script it registered for that site still runs | Chromium should check the site at each run. Not measured | E2E: registered, allowed, taken back, loaded |
| E4 | *Undo* of a *Remove* gives back more than there was | The old record comes back as it was, never a new list | unit |
| E5 | It removes something its manifest requires, and Chord asks for it again as if it were new | Refused, with Chrome's error | unit |

## F. Updates

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| F1 | An update asks for every site, and installs unseen (#591) | Held. The old version runs on, and the new one's files are deleted | E2E |
| F2 | What you allowed while using it becomes a way round: the new version requires it and adds one more | Compared with what you agreed to and allowed. The one more is *new* | unit |
| F3 | Small steps over many versions | Each is compared with what you agreed to, so each new thing is asked once | unit |
| F4 | The card shows one version, and another is installed | *Update* downloads again, checks the signature, and compares again. A different list: a new card | E2E |
| F5 | Asking at every check until you give in | One toast for each version. After *Keep the old version*, only Settings offers it | unit |
| F6 | A version that says the same list in other words | Compared by meaning: the same, or less, isn't new | unit |
| F7 | A site that moves from optional to required | New, unless you've allowed it | unit |
| F8 | A held version keeps you without a fix | Said on the card and in Settings (*It keeps working as it is*). Question 3 of the plan | none |
| F9 | Going back to an older Chord, which installs updates without asking | A stated limit. Back on this one, what the older Chord let in is compared with what you'd agreed to, and you're asked | unit |

## G. Profiles, private windows, agents

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| G1 | A yes in Work counts in Personal | One record for each extension in each profile. Each has its own folder, and its own session | E2E: the same extension in two |
| G2 | The card doesn't say which profile | Adding says *to Work*. The others are shown in a window of that profile | E2E |
| G3 | A private window's sites | Extensions don't run there, and a card is never shown there | unit |
| G4 | An extension allowed on a site runs in an agent's tab there | Its content scripts already do, and Settings → Agents says so. Its calls never list an agent's tab (#647). Whether `executeScript` can reach one by a guessed ID is checked in slice 2 | E2E |
| G5 | An agent presses *Allow* | The card is Chord's own view, which no agent's tool reaches | E2E |
| G6 | A yes goes to your other computers, or comes in with a file | Extensions aren't exported or synced | unit: the export has no `access` |

## H. Not breaking things

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| H1 | The yes works, but the click that asked does nothing | Its page is brought back before the answer is given (measured in the prototype: 20 of 20) | E2E: the same click asks, then runs a script and sends a message |
| H2 | The page's first `fetch` after a yes fails | Taken out first, then loaded (measured: no gap in 3 runs). The test asks at once | E2E, `--repeat-each` |
| H3 | It's told *installed* or *updated* again | Neither is sent by this load | E2E |
| H4 | Its menus, badge or `storage.session` are gone | Kept (D10) | E2E |
| H5 | Loading it again in the middle of its install step, or #690's | Not while it's being added, updated or loaded (rule 3 of *When it may ask*). A step its load cut short is done by the next one (#571) | sim |
| H6 | An extension with thousands of files takes long | Only the manifest is written. Nothing is copied | E2E: timed with a large one |
| H7 | Every launch takes longer | A file is read and written only for an extension that was given something. Measured before and after | `perf.spec.ts` |

## Where to look hardest

1. **C1 and D3:** one text for the card, the check and the manifest; and the record last.
2. **D8 to D11:** bringing an open page back is the newest idea here. Can anything but the extension's own page get that frame?
3. **A2 and A4:** whose click it was.
4. **C6 and C9:** is there another way to a site than the lists we read? `externally_connectable`, `web_accessible_resources`,
   `devtools_page`, `chrome_url_overrides` and `declarative_net_request` haven't been gone through.
