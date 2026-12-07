# S24: threat checklist

*Reviewed twice, before any code (4 blockers, 24 should-fix, 18 nits): the findings are in. Each row: what could go wrong, what stops
it, and the test. "Measured" is in [evidence.md](evidence.md). Everything else is a design, not built.*

**Who we defend against:** an extension you added that wants more than you'd give if you understood; one that was sold or taken
over, and updates; a website; an agent or the assistant acting in a page. **What they'd want:** a yes you didn't mean, a card that
says less than it gives, a yes that gives more than the card said, or one that can't be taken back.

**What a yes can't protect you from:** an extension you let read every site can read every site. The card has to say so.

## A. Who can make the card appear, and when

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| A1 | A website makes a card appear, or asks as an extension | Only an extension's own page or worker can ask. Who it is comes from the sender's origin or scope, as the browser process has it (`sender.ts`). A website's frame in an extension's page isn't it, nor is a content script | unit: the handler's rule; E2E: a website in the extension's page |
| A2 | It asks with nobody there: at launch, on a timer, in the night | A click of yours, or Enter or Space, in its own page, or on its button or menu item, in the last 5 s. Heard by main from the input itself. Other keys don't count, so typing in its page isn't a yes to being asked | unit; E2E: no click, a click 6 s ago, a letter, a click in another extension's page |
| A3 | The page says there was a click | Nothing the page sends counts. `navigator.userActivation` isn't read | unit |
| A4 | The assistant's or an agent's click counts as yours | The listener asks `isAgentInput`. And while the assistant's click sets things off in a tab of yours, every ask is refused | unit: the listener is in the invariants' list; E2E: an agent's click in an options page |
| A5 | One click, many cards | A click is used up by one ask. It's the extension's, not each page's, so two pages can't share one. One made while its card is up goes with the card, and the second of a double click on the card is none | unit; sim |
| A5a | Two cards of one extension, in two windows | One for each extension, anywhere, and none while it's being given something | unit; sim |
| A5b | It asks for thousands of sites, over and over, and Chord stands still | With no click, nothing of it is read. At most 1,000 things and 100,000 characters are. What's read is looked up, never held against each other | unit: what's read is counted; 20,000 sites in a manifest |
| A6 | A click on a website shown in the extension's page counts for the extension | It does, as in Chrome: it can show you anything in its own page anyway | a stated limit |
| A6a | The other way: a website, or another extension's page, frames this extension's page, and leads you to click in it | A click and an ask count only where the **top** page is that extension's. From a framed page, refused | unit; E2E: its page in a website's frame, clicked, asks |
| A6b | What has no line on any card (`alarms`) is given with none | It is, with a click. An install and an update say nothing of it either. Anything that has a line has a card | unit; sim |
| A7 | A click is kept for later: you press its button, and 4 s on it asks for something else | A stated limit: the card says what it asks, and who. 5 s is Chromium's own measure | none |
| A7a | A keyboard shortcut of the extension's, or a click in a website where its content script runs, isn't taken as yours | They don't count. Chrome counts the shortcut. A stated limit | none |
| A8 | It asks in a window it made, with no place for the card | The card is in the Chord window in front. If there's none, refused | E2E |
| A9 | It asks from a tab in the background, or its page stops being the one shown while the card is up | Only for a page that's shown. The card goes, as a no, when its page no longer is. A worker's ask needs a Chord window of that profile on screen | E2E |

## B. A yes you didn't mean

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| B1 | A click, a double click or Enter meant for the page lands on the card as it appears | Its buttons do nothing until it's on screen, nor for 500 ms from then. That time starts again at every click or key in that window while they're dead, a press on the card's own buttons too. It never takes the focus by itself, and Enter outside it isn't its | unit; E2E: clicks and Enter right as it comes, and for a second after |
| B2 | The popup is moved or sized under the pointer so that a double click lands on *Allow* | As B1, and the 500 ms start again if the card moves | E2E |
| B3 | The extension draws a card that looks like Chord's, or over it | The card is a view of Chord's own above the popup. A fake one gives nothing. The popup can't grow over it | E2E: the popup at its full size, the card on top |
| B3a | A window of the extension's own (`windows.create`, shown without the keyboard) lies over the card's words and leaves *Allow* | A window any extension made (two of one author's could cover each other's cards) over Chord's window ends its card, as a no, or keeps one from coming; that's looked at again at your answer. Shown, moved, resized, hidden or closed elsewhere, the 500 ms start again | unit |
| B4 | The page is fullscreen, and the card is missed or faked | It waits until that ends, or goes after its 5 minutes | E2E |
| B5 | Two asks, and *Allow* answers the other one | The card has an ID, and its exact list is kept in main. The renderer sends the ID and the choice, never a list | unit, sim |
| B6 | The page changes what it asked for after the card is up | The list is copied as it comes, and is what's written. Nothing is read from the page again | unit |
| B7 | The extension updates while the card is up, and the yes goes to another version | One queue for each extension. No update starts while its card is up, and no card while it updates. The yes names the version it was for | sim |
| B8 | Worn down: it asks at every click until you give in | One card for each click of yours, and none by itself. *Allow* isn't highlighted when it's a lot. After two *Not now* in a row to its cards, whatever they said, it's refused without a card until Chord starts again. *Allow* starts the count anew | unit; sim; E2E: ten asks with one click, and a third after two *Not now* |
| B7a | What the card left out, as the extension had it already, comes in unsaid: it gives that up while the card is up | What's to be given and said is worked out again before the answer, from what it holds then. If either isn't the same, it's a no | unit, simulation |
| B7c | What you allowed never finishes being given: it can't ask again, and gets no updates | After the time a turn has, it's a no, and you're told | unit, simulation |
| B7d | Another kind of card comes in the same window later | This one goes, as a no | unit, simulation |
| B7b | The card can't be shown, and whoever asked waits for nothing | It's a no at once, with no timer left | unit |
| B9 | It holds its own features back until you allow everything | A stated limit, as in Chrome. The card says what *everything* is | none |

## C. The card says less than it gives

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| C1 | A pattern reads as one site to us and as another to Chromium (`https://good.example@evil.example/*`, a port, a tab inside, `*` in the middle) | Read into a scheme, a host, a port and a path, then written out again from those. The card, the check and the manifest have that one text. Asked for while in use, one that can't be read is refused. Its path counts for nothing (C2). Chromium isn't asked after a load: the library stands in for `chrome.permissions` in every page of an extension, and Chromium's own list has other things in it | unit: a table from Chromium's own pattern tests. **E2E in CI: each pattern of that table is loaded by Electron,** as a host permission and as a content script's, and what Chromium then says the extension has is what Chord read |
| C1a | A **required** pattern Chord can't read is left out, so an update slips through, or the card says *It doesn't ask to see your sites* | It's never dropped. A host with letters outside ASCII is turned into `xn--…` first. What still can't be read is shown as it's written and counts as a lot. It's new in every comparison, unless the very same text was agreed to | unit: each junk pattern, as required, as optional, and in an update; with ports; the same text twice |
| C1d | A host Chord reads, writes out, and then can't read back, so it's gone from every list: a dot that isn't a plain one (`*://*.．/*`, `https://good.example。/*`), a wide `＊` | What's looked at is the host that comes out, and it has to come out of itself the same. One that doesn't is C1a's. Nothing that reads a list passes over what it can't read | unit: each, and 20,000 random ones: one site or one unread, never nothing, and the same after a save; E2E as C1 |
| C1b | `file:` and other schemes | `file:` gives nothing in Chord: not listed, and refused when asked for. Any scheme but `http`, `https`, `*` and `file` can't be read (C1a) | unit |
| C1c | A manifest Chromium reads and Chord doesn't: one with comments | Refused as you add it, held at an update | unit, E2E |
| C2 | Wide, but doesn't look it: `*://*.com/*`, `*://*.co.uk/*`, `*://*.amazonaws.com/*` (not a suffix, but there are some under it), `https://*/*`, `*://*/wp-admin/*`; or one port of every site (`https://*:8443/*`) | Endings come from the public suffix list. `https` alone is *every site*. On one port it says the port, and hides no other site. A path is ignored, because Chromium gives the whole site | unit |
| C3 | Hidden in a long list: fifty small sites and one that matters | Anything that's a lot is its own line, first. The three sites that are named are in Chord's order (the widest, then by name), never the manifest's. *and 47 more* opens all of them | unit, E2E |
| C4 | A site's name that looks like another, with letters from another alphabet | The same name as the permission card's: the host as Chromium has it, so `xn--…`. A long one is cut in the middle, never at its end, and so is a pattern Chord can't read: its path is what goes. Two that are shown alike are still two | unit |
| C5 | Asked for in parts, each small, until it's everything | Each card lists what's new. When the new part is most of what it has, the line says the whole. Settings shows it all together | unit |
| C6 | Sites that come in through `content_scripts`, not `host_permissions` | They count as the same (measured: they give `fetch` with your cookies) | unit |
| C6a | Sites that come in through `devtools_page`: its page runs a script in the page you inspect | *Read and change every site you open DevTools on*, and it's a lot | unit |
| C7 | A permission our table doesn't know, in a later Electron | Said as unknown, by name, and it counts as a lot. The name is the extension's text: cleaned and cut as its own name is. The names come from a copy in the repo, made by a script from Electron's and Chromium's sources at that version | unit: fails when the copy isn't `package.json`'s Electron, or has a name the table doesn't |
| C7a | A permission that isn't a text: `{"<all_urls>": []}` in a V2 one gives every site, and `{"system": ["storage"]}` gives `system.storage` (measured) | Read as Chromium reads it: the key, or the key with each of its children. With anything else Chromium won't load the extension (measured), and Chord says it as one it doesn't know | unit |
| C8 | One that does nothing today starts to work in a later Chord, with nobody asked | Only another Electron can make it work, and the table's test fails at each new one. The Chord that says it works writes it **out** of the manifest until you agree to it, and it's *more*. Not before: a worker that uses `chrome.proxy` as it starts would break without it | unit: the table. The rest comes with the first such Chord |
| C8a | Asked for while in use, with one that Chord can't give among others | All of it is refused, with no card and an error that says Chord can't give it. Never half a yes | unit, E2E |
| C9 | Two small ones that are a lot together (`cookies` with one bank; `scripting` alone, then a site) | `cookies` is *Use your sign-ins*, with the sites it has. A permission with no meaning of its own gets it as a site is given, and the card for the site says *Read and change* | unit |
| C10 | The extension's name: long, with a line break, turned around, or written as a sentence (*Nothing. Press Allow*) or as a site's | One line, cut to 45 characters, control and direction characters taken out, in its own direction, and in the name's style. No more than two accents on a letter, and no blank that's a letter. What else is the extension's own (a pattern, a permission's name) is given apart from Chord's words, so a closing quote in it closes nothing: the card sets it in its own style. The card always says under it *You clicked something in it that needs this*. The buttons don't contain it | unit, E2E |
| C11 | Its name or icon is a copy of a known extension's | *From the Chrome Web Store* opens its page there. Chord can't know which is the real one. A stated limit | none |
| C12 | `__MSG_name__` changes the name with the language | Adding: read from the package as Chromium will. After that: the loaded extension's | unit |
| C13 | A manifest key that isn't a permission gives a site away: `externally_connectable` | It lets websites send the extension messages. It gives the extension nothing of theirs but what they send (read). Not listed | none |
| C14 | `web_accessible_resources` | Websites can load its files, and see that it's there. It gives the extension nothing. Not listed, as in Chrome | none |
| C15 | `chrome_url_overrides`, `chrome_settings_overrides` | They do nothing: `chrome://newtab` doesn't load (measured), and Chord's new tab, home page and search stay Chord's | none: if an Electron makes them work, this is *more* |
| C16 | `declarative_net_request`'s own rules | They need `declarativeNetRequest`, which has its line. Redirects and headers need the site as well, which has its own | unit: the line |
| C17 | An API that's there and refuses: `proxy` sends nothing anywhere (*Access to extension API denied*, and the traffic stays direct), and pasting is refused with `clipboardRead` as without it (all measured) | As one that does nothing: not listed, not agreed to. The day one works, the table says so, and it's *more* (C8) | unit |
| C17a | `declarativeNetRequestFeedback` sounds like numbers of rules | Chord's extensions are unpacked ones to Electron, so it also sends the full address of all that a tab loads (measured). It has a line of its own, since `tabs` gives only the pages | unit |
| C18 | `management` | It lists your other extensions, and its line says so. Turning one off and removing it did nothing (measured) | unit |

## D. A yes gives more than the card said

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| D1 | It asks for what its manifest doesn't list | Refused, with Chrome's error, before any card. Optional is read from its own manifest: the one in its folder without what Chord marked as added. What Chromium never takes as optional isn't either, though it's listed | unit, E2E |
| D2 | It asks for one site and gets all the optional ones | The manifest gets the patterns that were asked for, and no others (measured: another optional site is still refused) | E2E |
| D3 | **A crash during a yes** leaves access that nobody recorded: the manifest is loaded before the record, and the record reaches the disk later (about 250 ms, read) | What Chord added is marked in the manifest. Before each load the file is made to say what the record does. The record is last, and is on the disk before the answer | unit; sim: killed at any step; E2E: killed right after the load, then launched |
| D3a | A crash during a *Remove* leaves what was removed | The other order: the record first, on the disk, then the load. If it can't be written down, it's taken back all the same, and whoever asked is told that a Chord killed now would have it again | unit; sim; E2E |
| D3b | **Two changes to one extension cross:** an update, a yes, a *Remove*, a new proxy, Undo | One queue for each extension in each profile, for every load, unload and manifest write. The manifest is made from the record as it is when its turn comes | a seeded simulation from the first slice on: all of these in every order |
| D3b1 | The extension loads itself again (`chrome.runtime.reload()`), which Electron does from the folder without Chord: in the middle of a change, or with its pages cut off | The queue listens for loads and unloads it didn't make, and takes one as an outside event. What's loaded is what Chord last wrote there, and a write is never in the folder before its turn | sim: at every step; E2E |
| D3c | A full disk, or a write that fails, leaves it broken or out | The new manifest and a copy of the old one are on the disk beside it first, while the old one is loaded. Only then is it taken out and the file moved in. If it has to go back, the copy takes its place, which needs no room | unit: each write failing; E2E: a folder that can't be written |
| D4 | The folder is another profile's too (two profiles that differ only in case, #319, whose copy failed) | Nothing is written in a folder another extension uses. The answer is *no* | unit |
| D5 | The folder's manifest was changed by something else | Chord writes it whole at each load. A program that can change Chord's files can do worse: not defended against | unit |
| D6 | What's the extension's own can't be told from what was allowed: a kept copy is lost, or a package brings Chord's mark itself | There's no copy to lose. The unpacker takes the mark out of a package. In a folder from before that, what it names is taken out, so it has less | unit: each, and any lists at all |
| D6a | An older Chord updated the extension, so the record is of another version | What you allowed is put in the new one's manifest only as far as it lists it | unit |
| D6b | Its record is junk or missing, and that counts as *agreed*, so an update that asks for anything goes in | What isn't written, or can't be read, wasn't agreed to. Only the migration's own mark says *from before this, agreed to what it has*. The extension runs on, and its next update is held. One site that can't be read costs that site, not the rest | unit: none, junk, one site, an older Chord's row |
| D6c | A later Chord writes a record this one can't read, after going back, and every extension's update is held at once | Keys are only added, and none changes its meaning. What isn't known is passed over | unit |
| D6d | The card says *asks for more* when nothing is more: the record was lost | It has words of its own, *needs your OK*, and lists what the installed version has already apart from what would be new | unit: lost whole, lost in part, nothing new; E2E |
| D7 | It isn't loaded, or is another extension, after a yes | The old manifest is written back and loaded. The answer is *no* | E2E: a manifest that won't load |
| D8 | The hidden frame gives a page something it shouldn't have | It's the same extension, with the same origin. Only the extension's own top pages get it, and only of a V3 extension that lists something optional: never a website's page, a content script, a sandboxed page or another extension's page | E2E |
| D9 | The frame passes on calls that Chord's library guards | The library's own APIs aren't in the frame, and go to main as before, with the same checks | unit |
| D9a | After a yes, the page's messages have the hidden frame's address as `sender.url`, and an extension that checks it refuses its own page | It's so (measured). The frame's address has the page's in it, and the library puts the page's, and frame 0, in what the extension's worker and pages hear: messages and ports. A content script still sees the frame's, which is a stated limit | E2E |
| D10 | `storage.session`, menus or what it listened for are kept for something other than this load | Only while one function takes it out and loads it again (`keepThrough`), and only if it's there at the end. One that went by itself just before that end isn't, though Electron still has it for a while. Another extension's go as ever | unit; E2E |
| D10a | What it set with a permission is kept as that's taken back: its menu item stays, and a click on it still gives `activeTab` | The library drops it as it reads what the extension has now. It asks again as a menu's built, and at the click: one can be open just then | unit: a row for each permission the library asks for, and one that's added without a row fails |
| D10b | Given, taken back and given again, what a page listened for the first time is heard again, or the API's events aren't there | An API that goes takes what listened there with it | unit, E2E |
| D10c | What a page stopped listening to is heard again after a load, or an event is heard twice | Each of Chromium's events is followed once, by whichever name it's reached. A page that was loaded again meanwhile isn't brought back | unit, E2E |
| D10d | A page is brought back and hears nothing of the library's events | It says again what it listens for | unit; E2E: it loads itself again, then it's given something |
| D11 | A page that stayed open from before a *Remove* in Settings goes on with the old rights | Chromium cuts off its calls as it's taken out (measured). Only then is it brought back, with what's left | E2E: `executeScript` and `fetch` from a page that was open |
| D12 | The proxy's or the ad blocker's wait is skipped for the moment it loads | The proxy is waited for before the extension is taken out, and the load goes through the host's own `load()`. The ad blocker's wait is checked in the queue's slice | unit |
| D13 | A yes for `*://` also works on `http`, where anyone on the network can be the site | The pattern asked for is what's given. When it covers both, its line says *also over connections that aren't secure*. For `http:` alone, *only over connections that aren't secure* | unit |

## E. Taking it back

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| E1 | It's gone from Settings and still works | *Remove* in Settings: the record is first, then the same load. Until the load is done, its line says so. If the load fails, the extension is out, and its row says it didn't load | E2E |
| E1a | The extension gave something back itself, and still has it for a while | The record and the library's checks are at once. Chromium's part goes at its next load, at the latest when Chord starts. It's what the extension chose to give up | unit; E2E: `contains` says no at once, and after a relaunch `executeScript` is refused |
| E2 | What it already put in a page stays | It does, until the page reloads, as in Chrome. Its calls are dead at once (measured) | E2E |
| E3 | A script it registered for that site still runs after the site was taken back | It doesn't: Chromium checks the site at each run (measured: a new page and a reloaded one, in its own world and the page's). Chord does nothing. It runs again if the site is allowed again | E2E: registered, allowed, taken back, loaded |
| E4 | *Undo* of a *Remove* gives back more than there was | The old record comes back as it was, never a new list. Taking something back from one that's removed is answered with a no, since *Undo* has it | unit, simulation |
| E5 | It removes something its manifest requires, and Chord asks for it again as if it were new | Refused, with Chrome's error | unit |
| E5a | An update requires what you gave, and you take that back as it goes in | It's a turn of its own, after the update's, and looks at what the version that's in then requires: a no, and any of the rest goes | unit, simulation, which looks at what runs |
| E6 | It removes nothing, again and again, and is loaded again each time | One that changes nothing is answered with no load | unit |

## F. Updates

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| F1 | An update asks for every site, and installs unseen (#591) | Held. The old version runs on, and the new one's files are deleted | E2E |
| F2 | What you allowed while using it becomes a way round: the new version requires it and adds one more | Compared with what you agreed to, and with the very things you allowed. The one more is *new* | unit |
| F2b | It's removed as it's being given something, and *Undo* brings it back with what was never answered with a yes | What isn't answered yet goes from its record before it's removed | unit, simulation |
| F2a | You allowed something wide (`*://*/*`), and an update requires a bank, every address and a DevTools page, all covered by it. Then you take the wide one back, and they stay | Only the very things you allowed go in as required with nobody asked. What a wide one covers is new, has its lines on the card, and waits | unit; simulation |
| F3 | Small steps over many versions, or one version gives something up and a later one takes it again unseen | What was agreed to is what the installed version requires, set again after each update. It shrinks too, so each new thing is asked for once | unit |
| F4 | The card shows one version, and another is installed | *Update* downloads again, checks the signature, and compares again. A different list: a new card | E2E |
| F5 | Asking at every check until you give in | One toast for each new **list**, not each version. After *Keep the old version*, a newer one with the same list stays held without a word. A held version isn't downloaded again at each check | unit |
| F6 | A version that says the same list in other words | Compared by meaning: the same, or less, isn't new | unit |
| F7 | A site that moves from optional to required | New, unless you've allowed it | unit |
| F8 | A held version keeps you without a fix | Said on the card and in Settings: *It won't get updates, including security fixes, until you allow this*, and since when. The old version stays for good unless you choose | unit: the row and its day |
| F9 | Going back to an older Chord, which installs updates without asking | A stated limit while you're there. Back on this one, the record is of another folder (D6a): what that version requires beyond what you'd agreed to is asked about, and it's left running meanwhile | unit |
| F10 | What's compared isn't what Chromium loads: a key twice in the manifest, a byte-order mark, a comment | The unpacker reads it with `JSON.parse` and writes it out again, so Chromium gets what Chord read. One it can't read fails there: the old version runs on, and there's nothing to say yes to | unit; E2E: a list twice |
| F11 | The comparison is old by the time the update goes in: agreed lists changed, it was removed and added, another update went in | It's made in the extension's turn (the queue's), with the record as it is then, before anything is taken out | unit: the record changes during the download; simulation: whatever runs was said yes to, looked at after every step |
| F12 | The card's list changes under your pointer, as a check finds another version, or you take back what it requires and the card left out | A card is for one list. With another it's another card, with another number, and takes no clicks for a moment. An answer with an old number does nothing | unit, E2E |
| F12a | You give it all that a held update asks for while its card is up: a card with no lines, and an update that waits for good | Nothing's left to ask, so the card goes and Settings' row with it. The next check puts the update in. Not in that moment: you're using the extension. Taken back before that, it waits for you again | unit, simulation |
| F13 | *Update* says yes to more than it showed | The yes is for that list alone: what you'd agreed to and what the card showed, never what you gave it while using it, which can be taken back as the update is on its way. What the download asks beyond that is held again, with its own card. And for the version you had then: once any other is in, it's over | unit, E2E, simulation |
| F14 | An extension goes back and forth between two lists, for a toast at each version | It's told once of each thing it asks: a toast comes only for something in the list that no toast or card has shown. That stays through other versions, and the store taking one back, until you've agreed to it | unit |
| F15 | The toast comes while nobody can see it (presenting, no window, its window minimized or behind another program), and never again | It's shown only in a window you're in, and told only then: at a check, or as that window gets the focus. The row in Settings is there from the start | unit |
| F16 | The store takes the version back | The row goes at the next check. What's installed is the newest there is | unit |
| F17 | A permission that starts to work in a later Chord counts as agreed, for an extension from before | What each extension has is written down the first time this Chord starts, by the names as they are that day | unit |
| F18 | A card in a private window, or one nobody asked for | Only your *Review* opens it, in a normal window of that profile, or the last one used if none shows that profile | unit |
| F19 | A key held down on *Review* presses a button of the card | *Keep the old version* has the keyboard, and a key's repeats press nothing | E2E |

## F2. Adding one

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| H1 | Some of it runs, or its rules are set, before you've said yes | It's only downloaded, checked and unpacked. Its turn, which is where anything of it is loaded, comes after *Add* | unit; simulation: nothing runs that wasn't said yes to; E2E |
| H2 | What's added isn't what the card showed: the store has another version by then | What was unpacked is what's shown and what's loaded. Its list is read once, and is what you've agreed to | unit |
| H3 | The card comes seconds after your click, over what you're typing or about to click | It never takes the keyboard: it's announced, and F6 goes to it. It takes no clicks for a moment, as any card that comes | E2E: typing goes on in the page |
| H4 | It's never answered: the window closes, or Chord quits | That's a no. The files go, at the latest as Chord starts again | unit |
| H5 | It's asked for twice, or for another profile meanwhile, and one unpacks over the other's files | One Add of an extension in a profile at a time. A folder is kept from the unpack until it's in, or not | unit |
| H6 | The name on the card isn't the one it'll have: `__MSG_name__` | Read from the package's own messages in English, then in its default language, as Chromium does in Electron (measured). Cleaned and cut. `default_locale` is the extension's text, so it's only ever a folder's name | unit: each way, and a path in `default_locale` |
| H7 | Cancel, then *Undo* of one removed before, or the other way round | The card's no removes only the files it unpacked | unit, simulation |
| H8 | *Undo*, and that one is updated, as the card waits: *Add* puts an older version in its place | It stays, unless the card's is newer | unit; found by the simulation |
| H9 | The chord it's to be added to is deleted, or has another's sign-ins by the time you press *Add*: it's installed for nobody | The card goes with the chord, as a no | unit |
| H10 | Another program changes its files while the card waits | Its manifest is read again in its turn, and a different one isn't added. Between that look and its load, and in its other files, it's not defended against: such a program can do worse (D5) | unit |

## G. Profiles, private windows, agents

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| G1 | A yes in Work counts in Personal | One record for each extension in each profile. Each has its own folder, and its own session | E2E: the same extension in two |
| G2 | The card doesn't say which profile | Adding says *to Work*. The others are shown in a window of that profile | E2E |
| G3 | A private window's sites | Extensions don't run there, and a card is never shown there | unit |
| G4 | An extension allowed on a site runs in an agent's tab there | Its content scripts already do, and Settings → Agents says so. Its calls never list an agent's tab (#647). Whether `executeScript` can reach one by a guessed ID is checked in slice 6 (pages brought back), with an agent's tab: moved from the manifest's slice, whose E2E has none | E2E |
| G5 | An agent presses *Allow* | The card is Chord's own view, which no agent's tool reaches | E2E |
| G6 | A yes goes to your other computers, or comes in with a file | Extensions aren't exported or synced | unit: the export has no `access` |

## H. Not breaking things

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| H1 | The yes works, but the click that asked does nothing | Its page is brought back before the answer is given (measured in the prototype: 20 of 20, on Linux). The answer waits for the worker to be up and for Chromium to have read its scripts (#721), at most 3 s; then for each page to have its APIs back, at most 6 s more (`BRING_BACK_MS`). A page not back by then is left as it is, its calls cut off as Chromium cut them, until it's opened again (not tested) | E2E **on Linux, macOS and Windows**: the same click asks for a site, then runs a script there and sends a message |
| H1a | The yes was to an API (`cookies`, `notifications`, `webNavigation`, `contextMenus`, native messaging), and the page that asked still has no such `chrome.…` | The library adds it to the pages it brings back, before the answer | E2E, on the three systems: the same click asks for `cookies` and reads one |
| H1b | A script or polyfill kept `chrome.tabs` from the start, and it's dead | The same objects stay, with their insides changed | E2E: a page that keeps them as it loads |
| H2 | The page's first `fetch` after a yes fails | Taken out first, then loaded (measured: no gap in 3 runs). The test asks at once | E2E, `--repeat-each` |
| H3 | It's told *installed* or *updated* again | Neither is sent by this load | E2E |
| H4 | Its menus, badge or `storage.session` are gone | Kept (D10) | E2E |
| H4a | What Chromium keeps for it is gone: Electron takes an extension out as if it were uninstalled | Kept, as far as was measured (`storage.local`, an alarm, a registered script, a dynamic and a session rule) | E2E, after a yes and after a *Remove*: `storage.local`, IndexedDB, an alarm, a registered script and a dynamic rule |
| H5 | Loading it again in the middle of its install step, or #690's | Not while it's being added, updated or loaded (rule 4 of *When it may ask*; an update that's held is at rest, and doesn't count). A step its load cut short is done by the next one (#571) | sim |
| H6 | An extension with thousands of files takes long | Only the manifest is written. Nothing is copied | E2E: timed with a large one |
| H7 | Every launch takes longer | Every store extension's manifest is read at each load, to make it say what its record does: 0.6 ms each (Fable, #855 r1). It's written only for one whose file says otherwise. Measured before and after | `perf.spec.ts` |
| H8 | A half-written note in an extension's page is lost | Chord never reloads an extension's page by itself. One that can't be brought back (no answer in time) is left as it is, and a toast offers *Reload*: that comes with the card | unit |
| H9 | It quietly stops in tabs you have open | A toast whenever it had scripts in any open tab. It names the site, or how many tabs, and has *Reload* if there's one | E2E: none, one and three tabs |
| H10 | The worker asked, goes idle and is stopped, and the card goes with it | The card is the extension's, not that worker's. It's then loaded again and hears `onAdded` | E2E |
| H11 | Launch's cleaning, or a folder split in two (#319), loses what's the extension's own | It's in the folder, so it goes and is copied with it | none needed |
| H12 | Every extension's page pays for what only some need | Listeners are wrapped only in pages of a V3 extension that lists something optional | unit; `perf.spec.ts` |

## Where to look hardest

1. **D3 to D3c:** the queue, the mark in the manifest and the two orders. Is there a load, unload or write that doesn't go through the queue?
   `start`, `restartIn`, `reconcile`, `installFromStore`, `updateFromStore`, `remove`, `loadUnpacked`, `splitShared`, `removeOrphanFolders`,
   #690's stand-in, and the extension's own `chrome.runtime.reload()`, which Electron does without Chord.
2. **C1 and C1a:** one text for the card, the check and the manifest, and nothing dropped.
3. **D8 to D11:** bringing an open page back is the newest idea here. Can anything but the extension's own page get that frame?
4. **A2, A4 and A6a:** whose click it was, and on what.
5. **Another way to a site than the lists we read.** The manifest's other keys have been gone through (C13 to C16).
