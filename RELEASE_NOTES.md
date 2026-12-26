# Release notes

Newest first. Entries are only ever added, never rewritten. Each release's GitHub page links here.

## 0.19.6 · preview · 2026-12-26

- **Command bar:**
  - Searching by a pasted or dropped image (and asking the assistant about a pasted image) works for full-sized photos and screenshots instead of failing silently.
- **Extensions:**
  - Extension frames no longer get stuck on a blank page when another navigation races with them.
  - `chrome.storage.sync` stays in sync across an extension's pages and frames, and reports changes under `sync`.
- **Agents' tabs:**
  - Closing an agent's tab waits for the page's close hold cleanly before finishing.
- **The assistant:**
  - Messages queued behind a failed reply stay in the chat and send in order instead of being dropped.
  - Claude Code and Codex show *Looking…* (or *Looking in WSL…* on Windows) until Chord finishes checking for them, instead of briefly saying *Not installed*.

## 0.19.5 · security · 2026-12-19

- **Security.** Chord is now on Electron 45.8.2, with Chromium 156.0.8078.159, which fixes security issues in Chromium. Update soon.
- **Security hardening across Chord.** Tightened checks on extensions, redirected PDF downloads, media artwork, Safe Browsing addresses, passkeys in agents' tabs, local agent connections, WSL sign-in, sync folders, and Chord Player.
- **Passwords, Sync, and Effects:**
  - Choosing **Save as new** on a password change card saves a new sign-in instead of replacing an existing account's password.
  - Sync keeps your current key intact if rekeying fails, preserves queued local Effects edits when another device deletes them, and no longer records deletions for temporary agent chords.
  - Effects keep working after idle periods instead of stopping after five cycles.
- **Assistant, dictation, and windows:**
  - Stopping a Codex reply right after sending stops it reliably, and dictation handles missing model files and short recordings cleanly.
  - Pressing Escape while renaming a folder cancels the rename without saving, closing a private window drops any in-flight screenshot, and auto-PiP, mini windows, screen sharing, and DevTools clean up properly when tabs or windows close.

## 0.19.4 · security · 2026-12-17

- **Security.** Chord is now on Electron 45.8.0, with Chromium 156.0.8078.149, which fixes security issues in Chromium. Update soon. (0.19.3 was not published.)
- **Window management for multi-window web apps.** Sites can ask to manage windows across your screens, remember your answer in mini windows and popups, and restore a multi-window layout from a single click.
- **Site permissions from the page you're on.** Click the **Site permissions** button beside the address (or the site pill in a mini window, or right-click → **Site permissions**) to allow, block, or reset any permission for that site right away—without waiting for a prompt. Hidden popovers stay ready so the card opens right away.
- **Extensions:** multi-window tab queries, window focus updates, and port checks in permission lookups now match Chrome.

## 0.19.3 · security · 2026-12-17

- **Security.** Chord is now on Electron 45.8.0, with Chromium 156.0.8078.149, which fixes security issues in Chromium. Update soon.
- **Window management for multi-window web apps.** Sites can ask to manage windows across your screens, remember your answer in mini windows and popups, and restore a multi-window layout from a single click.
- **Site permissions from the page you're on.** Click the **Site permissions** button beside the address (or the site pill in a mini window, or right-click → **Site permissions**) to allow, block, or reset any permission for that site right away—without waiting for a prompt. Hidden popovers stay ready so the card opens right away.
- **Extensions:** multi-window tab queries, window focus updates, and port checks in permission lookups now match Chrome.

## 0.19.2 · security · 2026-12-09

- **Security.** Chord is now on Electron 45.7.0, with Chromium 156.0.8078.129, which fixes security issues in Chromium. Update soon.
- **Signing in with Google works.** Google's sign-in pages now hear that you're using Chord, so sign-in isn't turned away with *"This browser or app may not be secure."* Every other site still sees the standard Chromium browser string.
- **Extensions:**
  - **An extension can ask for more as you use it.** Click something in an extension's page or popup that needs another site or permission, and Chord asks in its own card over it. Say *Allow*, and it has it at once while its open pages keep running.
  - **Websites reach only the extension pages meant for them.** A website can no longer open or redirect to an extension's private pages, and pages an extension puts in a sandbox keep that sandbox when they open a new tab or window.
  - **Extensions start without getting stuck.** Extensions load one at a time after ad blocking is ready, and a background worker that gets stuck starting is restarted on its own without waiting for you to click its button.
- **The assistant:**
  - **What a page sends stays held while the assistant acts.** Parts of a page from other sites have their responses held through the step, and a window or frame closed from elsewhere waits until Chord has checked what it sent.
  - **Models on your computer:** every local Ollama model gets the pages you attach right away, and keeps the start of a long page in view as it reads further on.
- **Faster and lighter:**
  - **Pages with parts from many sites use less memory** — about two-fifths less in each extra frame when an extension is installed.
  - **Links in Peek and mini windows** follow as a click in the page itself, keeping where you came from.
  - **Chord Player** updates to 0.3.1.

## 0.19.1 · preview · 2026-12-06

- **Agents' tabs:** installed extensions' pages, background workers and frames can't run scripts in an agent's tab or change its zoom. Before, an agent's tab stayed out of extensions' lists, and an extension could still reach it by number or through a frame. Developer Tools opened on Peek, a mini window, a popup or an extension's window also open without extensions.
- **Extensions:**
  - **Adding an extension asks first,** listing what it can read and do.
  - **An update that asks for more** waits until you agree, and the version you have keeps working meanwhile.
  - **What an extension's popup or window asks** shows as Chord's own card, and its own windows close when you remove the extension.
  - **An extension that's stuck** opens from its button anyway, after a few seconds. Before, pressing its button did nothing until you quit Chord.
  - **A slow popup** no longer takes the keyboard if you've already clicked back into the page or opened something else.
- **Leaving a page with unsaved changes asks first, in Chord's own card,** over that page alone, when you close a tab or window or quit.
- **Links that open an app:**
  - **Always open:** tick *Always open … from …* on the card, and links of that kind from that site open the app without asking next time. *Stop always* on the toast, or *Remove* in Settings → Site permissions, makes it ask again.
  - **Peek and mini windows** now show the card and open app links too.
- **Updates stay in view until you answer.** Where Chord updates itself (the Windows installer and the AppImage), *Restart to update* no longer goes away after six seconds, and an update button stays at the bottom of the sidebar until Chord restarts.
- **The assistant and dictation:**
  - **A model on your computer reads a long page to its end.** Before, it could stop partway and say the page didn't have what you asked about.
  - **With the speech model's card closed,** a ring around the microphone shows how far its download is, and a line above the box says if the download stopped or ran out of room. The card also says up front that your disk needs 1.6 GB free.
  - **When nothing is heard,** Chord names the microphone it listened to, and Settings → Assistant → Dictation lists **All 25 languages**.
- **Fixes:**
  - **Pages' questions:** while a page asks something, its card stays above find, menus and Chord's own cards so who is asking isn't covered, and fits in the smallest window alongside the assistant's message box. Questions that ask for text now work inside frames too, blank ones included.
  - **Quitting and other windows:** once quitting starts it finishes cleanly, updates reopen your links without passing another app's words as switches, and keys or clicks in Settings or another Chord window never act on the tab behind.

## 0.19.0 · preview · 2026-12-05

- **Talk instead of typing to the assistant.** Click the microphone beside Send, or hold Ctrl+Shift+D (⌃⇧D on a Mac), and what you say goes into the message box. Nothing is sent until you send it.
  - **It all happens on your computer.** Your voice never leaves it, and the sound is never saved to disk.
  - **It needs a speech model first,** from Hugging Face, once. Nothing is downloaded until you say so. You can keep browsing meanwhile, and a download that stops goes on from where it was. Chord tells you once you can talk. After that, dictation works offline.
  - **Two ways to write.** *Shows words as you talk* puts them in the box about every second, in **English**: a 660 MB download, and about 1 GB of memory while you dictate. *Writes when you stop* writes **English, German, French, Spanish and 21 more European languages**, and is better for long texts: 670 MB, and about 1.2 GB. Both need about 1.6 GB of free memory as they start. Settings → Assistant → Dictation has both, and removes them.
  - **Which one it suggests:** the one that writes your computer's language. In English, words as you talk, on a computer with at least four processors and 8 GB of memory, or a Mac with Apple's processor and 16 GB. Others get the one that writes when you stop, Linux on Arm among them. You can choose either anywhere.
  - **How fast:** on four-processor PCs in our tests, with words as you talk, the last word was there about a second after letting go, and on Windows on Arm about a second and a half. The first time, and again after a minute without dictating, the first words take about five or six seconds, and Chord says that they come in a moment. Keep talking: what you say meanwhile is written too.
  - **On a slow or very busy computer** the words come late. If it can't keep up, Chord says so, and offers to write when you stop instead.
  - **What you said isn't lost.** Close the panel, open another chat or go to another window, and the microphone closes, but what you said is still written down, in the chat you said it in. Only ✕ and Esc throw it away. If Chord can't write something down, it keeps the sound in memory for two minutes, and *Try again* writes the rest.
  - **In English, it's written as you'd type it.** *um* and *uh* go, *five dollars and ninety five cents* is *$5.95*, and *go to example dot com* is *go to example.com*. Where it isn't sure, as with an *um* in a short message, your words stay as you said them. *Tidy up what I say* turns this off.
  - **Noise isn't written down as words.** Words with no speech behind them stay out of the box. They're shown under it, with *Put it in*. Other people talking, or a TV, count as speech.
  - **Read before you send.** It gets words wrong, names above all, and more often with other voices around. One Undo takes out what you said, and so does Esc while you're talking.
  - **Limits:** two minutes at a time. No other languages yet, Japanese, Chinese, Arabic and Hindi among them. Email addresses stay in words. It's only in the assistant's message box, not in web pages. Quitting Chord while it still writes loses what isn't written yet.
- **The assistant:**
  - **A page that couldn't be loaded isn't read.** The message box said it was reading it, and Chord's error page went along with your message.
  - **More of an answer is drawn as it was meant:** small headings, code and lists written in other ways, and tables with empty lines in them. A quotation that's only a link to its source now says its words.
  - **A long page** that a model on your computer reads in parts shows as read once, not three times.
  - **The assistant's setup** says once what each app needs, and doesn't say Ollama isn't running before it has checked.
- **Fixes:**
  - **In a narrow sidebar,** a message with buttons has its room. Before, it could be squeezed to one or two letters a line.

## 0.18.1 · preview · 2026-12-04

- **When Safe Browsing warns you about a page:**
  - **The assistant and agents are told why they can't read it:** Chord closed the page and is warning you. Before, they heard only that the tab couldn't be loaded, and could try again.
  - **Fewer harmless pages are closed** along with a dangerous one. A link you open in a new tab can still close with the page it came from, if that page turns out to be dangerous before the link's own page is there.
  - **What a dangerous page wrote in another tab** is closed with it in two more cases.
  - **A window opened from a mini window** has its warning in the browser window you used last.
- **After Chord starts, typing and shortcuts work at once.** On Linux they could do nothing until you clicked.

## 0.18.0 · preview · 2026-12-04

- **Security.** Chord is now on Electron 45.6.1, with Chromium 156.0.8078.129, which fixes security issues in Chromium. Update soon.
  - **Dangerous pages:** a page Safe Browsing says is dangerous is closed at once, with what it wrote or opened, and the warning stands with no page behind it. Before, one could stay behind the warning or get round it.
  - **Agents' tabs:** an installed extension can't send an agent's tab to another page. Before, one could, with no permissions.
  - **The assistant's tab:** while the assistant acts in your tab, what a window that tab can reach sends is held for your answer as the tab's own is. Before, a part of such a window could get round that.
- **A page's messages are Chord's own.** When a page shows a message, asks you to confirm something or asks for a word of text, it's a card in your chord's colors, over that page alone. Before, it was the system's box over all of Chord, and pages that asked for text got an error.
  - **It says who asks:** *example.com asks*, with the site's whole address. A part of the page from another site is named by its own site.
  - **The rest of Chord goes on.** In a split only that pane is dimmed. A tab behind waits, with a dot on its row, until you look.
  - **A page that keeps asking** can be told to stop: *Don’t let this page show more until it reloads*.
  - **What the card can't tell you:** whether the site is honest. The first line is Chord's, and the words below it are the page's. A page can also draw a card of its own that looks like Chord's, inside the page, so a site's name alone is no proof.
  - An extension's own popup or window still gets the system's box.
- **Links that open an app work.** A link to Zoom, Slack or your mail app did nothing in Chord. Now Chord asks, *Open Zoom?*, says which site wants to, and opens it when you say so. With no app for it, Chord says that too.
  - **Links that open a new tab,** as many mail links do, work the same way, and leave no empty tab. So does such an address you type yourself.
  - **A page can't wear you down:** it gets one ask to start with, and one for each click or key of yours. After *Not now*, that app stays quiet on that page.
  - **Mail links** can fill in who it's to, the subject and the text, and nothing else.
  - **Not yet:** an *Always* choice, and links in Peek, in mini windows and in another site's part of a page. Links for remote access (`ssh`), phone calls, Office files and the system's own tools are never opened.
- **Cards wait a moment before a click counts.** Every card over a page (permissions, sign-ins, sharing, the app links above) takes no clicks for half a second after one comes, goes or moves. A page could otherwise bring up *Allow* just as you click something else. Keys work as before.
- **The assistant can use a model on your own computer.** If you have [Ollama](https://ollama.com), its chat models are there beside Claude Code and Codex. It reads the page you're on and drafts what you'll post, and what you ask stays on your computer. It's off until you turn it on, in Settings → Assistant or in the panel's setup.
  - **It makes more mistakes** than Claude Code or Codex, and a page can get it to say something false. Check what it says before you rely on it or post it, even when Chord shows no warning.
  - **Local means here.** Ollama can also pass a model on to its cloud or to another computer. Chord doesn't list those, and refuses them in a chat that has one.
  - **A chat that stayed here stays here.** Pick Claude Code or Codex in it, and Chord starts a new chat, with nothing of the old one.
  - **What it does:** it reads and writes back. It doesn't click, type, fill in forms or make Effects, and it doesn't link to where it found an answer.
  - **Very long pages:** it can miss what's near the end of one, and say the page doesn't have it.
  - **Going back to an older Chord:** if you go back to 0.17.1 or before after using a local model, Chord's window may stay blank. Update again to get it back. Your chats aren't lost.
- **Chord fits at larger interface sizes.** At 125% and 150% (Settings → Appearance), and in small windows at any size:
  - **Settings** opens at a size that fits, and its text and controls are no longer squeezed or cut off.
  - **Cards, Peek, the command bar and the extensions list** stay inside the window. The command bar's results scroll, with the chosen one in view.
  - **The smallest window is taller** at 125% and 150%, so the sidebar keeps room for your tabs. On a screen 1080 tall, a window snapped to a quarter of it is shorter than that.
  - **A mini window's bar** keeps the site's name when its chord's name is long.
- **The message box grows with what you write.** Wrapped lines count too, up to 40% of the panel. To make it taller, drag the line above it, or use ↑ and ↓ on that line. Double-click it to go back.
- **Sites on your Never read list stay out of pictures.** When the assistant or an agent asks for a picture of a page that has a part from a listed site in it, there's no picture, and the chat says why. Before, that part was in it.
  - A listed site that many pages embed means no pictures of those pages at all.
  - Images and videos that the page itself shows from a listed site can still be in a picture.
- **Never read sites sync one by one.** A site you put on the assistant's list on one computer is no longer dropped by a change on another.
  - Update Chord on every computer before you turn sync on, or change its passphrase: an older one that joins with a Never read list of its own can lose it. Until every computer has 0.18, take sites off the list on one that has, and keep it under 500 sites: an older Chord reads no more. An older Chord can add sites, but not take them off for the others, and can bring one back that you took off while it hadn't synced.
  - An address with a user name in it, and one written `*.example.com`, are now kept as the site they mean. Before, they matched nothing, or another name.
- **Extensions:**
  - **What they see of your tabs:** a tab's address, title and icon are only for an extension with the permission for tabs, or with access to that site, as in Chrome. Click the button of one that asks only for the tab you use it on, and it sees that tab's. Some extensions may show less than before.
  - **Blocking rules work from the start and after updates.** An extension that only has blocking rules never blocked anything, and one whose rules changed in an update could stop blocking. The lists you've turned on or off yourself are kept.
  - **Tabs that come back after a relaunch** have their extensions at once. Before, an extension's part in a page could be missing there until you reloaded it.
  - **A link opened in the background stays there** with an extension installed. Before, it came to the front, and adding your first extension could take you to another tab.
- **Dragging tabs:**
  - **A tab goes where the pointer is.** Let go in the sidebar, it no longer lands in a split or in another chord because part of its row was over there.
  - **With the sidebar hidden and peeking,** it stays while you drag a tab, and a tab you let go on it never ends up in a split with the page under it.
  - **In a long list on a slow computer,** the list no longer slips a row after you let go.
- **The assistant's answers show as they were meant.** Quotations, tables and dividing lines are drawn. Before, you saw the marks they're written with. Numbered lists keep their numbers.
- **The assistant's chats:**
  - **A chat's copy goes when you switch apps.** Claude Code and Codex keep a copy of each chat of theirs. Switching a chat from one to the other left the first one's behind for good, even after you deleted the chat. Now it's deleted at the switch. Copies left behind before this stay.
  - **A chat you delete as it's answering** is gone for good.
  - **After an import or its Undo,** the next message in an open chat is answered. Before, it could stay at *Working…*.
  - **A message waiting its turn** keeps its own images.
  - **What you type belongs to its chat,** also when you close the panel or open another chat right away.
- **Fixes:**
  - **Quitting** no longer hangs when a part of Chord is stuck. It takes a few seconds at most.
  - **Answering a page's message** could close Chord, if the part of the page that asked was gone and the assistant or developer tools were in the tab.
  - **A card that was done** could stay on screen when another card was up.

## 0.17.1 · security · 2026-12-03

- **Security.** Extensions are held to the permissions they ask for, much as in Chrome. If you use extensions, update to 0.17.1.
  - Some extensions may stop working, or do less, until Chord can ask you for extra permissions.
  - Still on Electron 45.6.0 (Chromium 156.0.8078.114), as 0.17.0 was.
  - Before 0.17.1, an extension you had added could read and change websites' cookies without asking for permission to, and act as another extension.
- **Sites stay quick after you say Don't to the assistant.** When the assistant worked on some sites and you answered *Don't* to what they tried to send, many pages then loaded slowly until Chord was restarted, and a new tab could stay blank. New in 0.17.0, and fixed.
- **Adding an extension is quicker.** Chord says *Added* once the extension is loaded and its blocking rules are on. Before, many extensions showed *Adding…* for 15 seconds though they already worked.
- **A tab you drag in a long list lands under the pointer.** On a slow computer, a tab let go at the edge of Pinned or Today could land far above, out of sight.
- **Tabs after a proxy change:** a tab that had been playing sound no longer keeps its speaker icon, and stay awake, after its page is loaded again.
- **Stopping a share** whose part of the page is already gone ends it at once.
- **Your clipboard after the assistant acts:** when a page copies something slowly during a step, what you had copied before is put back.

## 0.17.0 · preview · 2026-12-02

- **Pages a site limits keep their limits in Chord.** A site can limit a part of its page (a *sandboxed frame*: an embedded ad, a mail message, a widget from someone else), or a whole page, so that what's in it can't do everything a page can.
  - **New tabs from it keep the limits**, as in Chrome: a link it opens in a new tab is still limited there. Before, Chord opened those links as ordinary pages.
  - **In Peek and mini windows too.**
    - A link to another site from a pinned tab's limited part opens in Peek with its limits. Peek's *Open as tab* keeps them.
    - A link in a limited part of Peek's page that opens a new tab opens behind, and Chord says *Opened in a new tab · Show*.
    - In a mini window, such a link opens in a mini window of its own.
    - A link you click in Peek's or a mini window's own page, outside any limited part, still loads right there.
  - **From the page's menu and from reader view:** *Open link in new tab* on a link in a limited part of a page keeps its limits too. In reader view of a limited tab, links go in the tab itself.
  - **After a relaunch, or when such a tab wakes from sleep,** Chord makes its page again with the same limits. If it can't, the tab says so, with *Try again* and *Close tab*.
  - **A tab from an ordinary page stays ordinary:** a link from a page with no limits that didn't finish loading comes back as a normal tab after a relaunch. A page that limits itself still does.
- **The assistant acts only where nothing else can act through it.**
  - **Connected tabs:** the assistant won't act in a tab that another page of the same site can reach (one it opened, or one that opened it), because that page could act through it.
  - **The rest of the site waits:** while the assistant takes a step in your tab, the site's background workers, its other windows and the page's frames can't send anything, unless the assistant's card asks you first. A window that joins them partway through is held too, before the assistant's next click or keystroke.
  - **A page that closes itself mid-step stays open.** What it was sending as it went waits for your answer, and the chat says *The page tried to close itself while the assistant acted; Chord kept it open, and what it sent as it went waits on your answer*. A window connected to the page is kept open the same way.
  - **Parts of a page removed mid-step:** when a page removes a part of itself from another site while that part's send is waiting for your answer, the send is dropped. Before, it could go out without you. This holds in an agent's own tabs too.
  - **If you use one of the page's other windows** while the assistant takes a step, the step stops, and the chat says *You used another window of this page, so I stopped this step*. Ask it to go on when you're ready.
  - **A page can't go full screen, lock your pointer or ask to share your screen** off the assistant's click. The chat says it tried.
  - **A page that gets around the hold is stopped.** While the assistant or an agent acts in a tab, Chord holds what the page sends and asks you first. If a page gets around that, Chord now stops, says so, and won't act there again until you load the page again or close the tab. It won't act on the same site in another tab meanwhile either. This limits the problem, but doesn't remove it: what the page sends in that moment can still go out.
- **What the assistant does in your tab stays checked on pages that rewrite themselves.**
  - **Rewritten pages:** a page that rewrites itself while the assistant acts there can no longer switch off Chord's watch on what it copies. In an agent's own tab, the agent still hears that such a page tried to print.
  - **Slow copies:** when the assistant's click makes a page copy something and the page is slow about it, your clipboard is still put back.
- **An agent's typing stays where Chord checked, in new frames too.** A frame from elsewhere that a page adds while an agent is typing is blocked from its first moment, so the agent's keys don't land in it.
- **Stop's key stops the assistant cleanly.**
  - Pressing Ctrl+. (⌘. on a Mac) in a page while the assistant acts there now does exactly what the Stop button does. Whatever the page put on your clipboard while the assistant acted is put back, and the chat doesn't say *you used the tab*.
  - Chord's other shortcuts pressed in a page no longer count as you taking the tab over from the assistant, or as pausing an agent in its own tab.
  - A shortcut that Chord doesn't act on still goes to the page, and still counts as you using it.
- **A tab shared with an agent stays with the sign-ins you shared it with.** If the tab moves to a chord with its own sign-ins, or its chord's sign-ins change, the share ends, so the agent never reads it as your other account. Chord says so, for example *Moved to Work (sign-ins differ, so it reloaded and is no longer shared)*.
- **Changing a proxy now reaches pages already open.** Before, a page's open connection, such as a live feed, a chat or a stream still playing, kept going the old way after you set or changed a proxy.
  - **The pages that use the changed proxy load again through it.** A tab on screen loads at once, and one off screen when you show it. Tabs that are busy (playing sound, an agent working there, sharing) load again at once.
  - **An open Peek or mini window** closes and comes back as a tab in the background.
  - **What you'd lose:** something half typed in a page can go, as with any reload. A page that was the answer to a form you sent loads its address again, and the form is never sent twice.
  - Downloads under way finish as they started. Settings says all this before you change it.
- **Sharing your screen: what Chord shows is what's happening.** A page can no longer make Chord show your share as stopped while it's still capturing your screen or window.
- **Pages can do less without you:**
  - **Windows without end:** a page that keeps opening tabs or windows on its own is stopped after three in ten seconds, and Chord says *Chord stopped this page from opening more tabs or windows on its own.* Up to two that open right after your click or key press are yours, and don't count.
  - **Full screen** needs your click or key press first, as in Chrome.
  - **Cookies inside another site's page:** when a part of a page from another site asks to use its own cookies there, Chord now says no. Before, it said yes without asking you.
- **Full page screenshots take the whole page** on sites that scroll inside a panel, such as mail, chat and dashboards. Before, *Full page* gave the same picture as *Visible* there. The page is put back as it was, scroll and all.
- **Passwords:**
  - **Web components:** sign-ins on pages built from web components, with no form around the fields, are offered for saving when you sign in.
  - **Sign-ins inside a frame** from the page's own site are judged by the frame's own answer, as a page's are. A wrong password (the site says no, or shows its form again) never leaves a save card.
  - **Limited frames:** a frame the site has limited in another way than the usual one is never filled.
  - **Limited pages:** a sign-in page the site serves as limited is never filled or offered for saving, unlike in Chrome.
- **Extensions:**
  - **Adding from the Chrome Web Store** works reliably on macOS. For an extension that runs something of its own in the background, its ad or content blocking is turned on when it's added, and it's told it was installed. (After an update, see *Known limits*.) Before, on macOS this could silently not happen, with *Adding…* shown for half a minute.
  - **No repeats:** an extension updated, or removed and added again, never hears an earlier version's install a second time.
- **Sync:**
  - **Chord never makes your sync folder again by itself.** If the folder you chose for sync is moved, deleted or not there yet (a drive that isn't connected), Chord waits for it and doesn't create an empty one in its place.
  - **A chord's own proxy, set on another computer:** a proxy stays on the computer you set it on. Settings → Privacy → Proxy now says when a chord has one elsewhere and none here: *Work has its own proxy on Desk, not on this one.* Only which chords have one syncs, never its address.
- **Agents read pages faster.** The outline an agent gets of a page takes about 30% less time on a typical page. Very long pages take as long as before.
- **Fixes:**
  - **Move tab up and Move tab down work.** Ctrl+Shift+PageUp and PageDown (⌘⌥⇧↑ and ↓ on a Mac) move the tab you're on one place in its list. Before, they did nothing in Chord, and the page got the key.
  - **A long Pinned list:** a tab you drag lands where it showed as you let go, and the list no longer jumps back to the top a moment after.
  - **Restored tabs keep their names** while they load, after a relaunch or when a sleeping tab wakes, instead of showing the site's address for a moment.
  - **AltGr:** on keyboards that type brackets with AltGr, the brackets are typed even when AltGr reaches Chord as Ctrl+Alt too, as a remote desktop can send it. They never move you between a split's panes.
- **Electron 45.6.0,** with Chromium 156.0.8078.114.
- **Under the hood:** CI runs a job again by itself when GitHub had no machine for it, new speed budgets for a first launch, and many test-only fixes for flaky tests.
- **Known limits:**
  - **A page closing during the assistant's step** isn't always held. A page or window you've never clicked or typed in can still close itself, and so can one that's closed from another page or frame. What it was sending as it closed can then go out without the assistant's card asking you first.
  - **Full page screenshots** of a list that draws its rows only as you scroll show just the rows it had drawn, with the rest blank. On a few sites, where the panel is fixed in place or built inside a web component, *Full page* still gives only what's on screen.
  - **An extension's blocking after it updates:** when an update changes an extension's blocking rules, they can all stay off, unless the extension turns them on itself. To get them back, remove the extension, close Chord and open it again, then add the extension again. Removing and adding it without closing Chord isn't enough, and a later update can turn them off again.
  - **Ad blockers made only of rules:** an extension that's nothing but blocking rules, with nothing of its own running in the background, shows as added but blocks nothing yet. Chord's own ad blocking isn't affected.
  - **Dragging a tab down a long Pinned list on a slow computer:** if you hold it at the bottom edge while the list scrolls a long way, it can land far above where you let go. This happens more often than in 0.16.0. Before you let go, move the tab back from the edge and wait a moment: it then lands where it shows. If it has already landed in the wrong place, drag it again.

## 0.16.0 · preview · 2026-11-30

- **Security.** A fix for screen-capture permissions.
  - Before 0.16.0, a page could capture your whole screen without asking. Update to 0.16.0 or later.
- **A proxy that isn't working never lets a page load without it.** If Chord can't set a chord's proxy, or the proxy for every chord, that chord's pages wait instead of loading straight to the site. Chord keeps trying, after a second and then more and more slowly, and the pages go on by themselves once it works.
  - **You're told where it's failing.** A toast says *Work's proxy isn't working. Its pages are waiting*, with **Settings**. The proxy icon in that chord's header turns the warning colour, and clicking it opens its proxy settings.
  - **Settings → Privacy → Proxy** shows *Can't use Work's proxy* (or *Can't use this proxy*), with why and **Try again**.
- **Pages wait for their proxy and ad blocking in more places.** Undoing a change to a chord's sign-ins or proxy, restoring a deleted chord, Reload, Back and Forward, a mini window's buttons, an extension moving a tab, and the agent's and the assistant's own page loads all now wait until the chord's proxy is set and its ad-blocking rules are on. Before, these could load a page outside the proxy for a moment.
- **What you type never goes around your proxy.** The first search suggestions after Chord started, or the first typed in a chord with its own proxy, could reach the search site straight from this computer, around the proxy. Chord now waits until the proxy is really in use before anything new goes out: suggestions, private windows, a chord with its own sign-ins, and Chord's own update check.
  - **Spelling** waits for the proxy too, and downloads its dictionary once the proxy works. In Google-free mode it still never downloads from Google. Spelling works when Chord starts again with a proxy saved, changing the language in Settings no longer loses the dictionary, and spelling stays off when you've turned it off.
  - **Extensions** wait for the proxy too: one loading or updating in a chord starts only once that chord's proxy is in use, so nothing it sends first goes around it.
  - A proxy set up by a PAC file whose server takes more than 10 seconds to answer is said not to be working, and that chord's pages wait.
- **Tab icons from other sites don't get your cookies.** When a page names another site's image as its icon, Chord now fetches it without that site's cookies, as Chrome does, so a page can't use its icon to send a site your signed-in cookies.
- **Settings says when ad blocking didn't start.** If ad blocking couldn't start for a chord, Settings → Privacy shows *Not blocking in Work*, with **Try again**. That chord's pages load without blocking meanwhile, rather than waiting.
  - A page's first load also waits for its chord's ad blocking a little longer when Chromium is slow to start it, so the first page is blocked too.
  - **Try again that fails again** is said again to screen readers (*Still not blocking in Work*), not left silent. And turning ad blocking off and on while a chord's rules are going in never leaves that chord quietly not blocking.
- **Sign-ins and extensions stay with the right chord.** Chords whose sign-ins are kept separately no longer risk sharing, or losing, their sign-ins or extension files when their internal names differ only in upper and lower case. When a chord shares the usual sign-ins again, the extensions installed for its old sign-ins are removed with them, and those sign-ins are deleted from disk as they should be.
- **Agents act more precisely:**
  - A step on a list where rows look alike never acts on a different row than the one the agent saw. When the page redraws look-alikes, Chord refuses and says how to pick one.
  - **Inside a frame from the page's own site,** agents can read it, click and hover on what's in it, type, press keys and pick choices, in their own tabs, with the same checks as on the page itself. A frame Chord can't point into safely is refused, never clicked in the wrong place.
  - **A frame from another part of the page's site,** such as the payment frame on a shop's checkout, can now be read by an agent in its own tab, marked with where it comes from. Agents can't act in it yet. Frames from other sites, and sites on your *Never read* list, are never read. An agent waiting for text to go counts what those frames show, so it doesn't call the text gone while one still shows it.
  - **An agent's typing goes only where Chord checked.** That holds inside frames, on pages that rewrite themselves, and when the page moves the focus as you type: text never lands in another field, such as a password box.
    - Typing is no longer refused on pages that add a checkbox, a read-only preview of what you type, or a disabled copy of the field as you type, and fields a page makes while the agent types are checked too.
    - Text that lands in a field the page then removes, hides or makes uneditable is still caught.
  - **Step cards say what the step is.** A click on an everyday button, such as *View order*, asks *Click “View order” on shop.example?*, with a line saying what it could do. Before, the title named what the button's words seemed to risk, such as *Place the order?* over *View order*.
  - **When you say Don't to what a page tried to send** after a step went in, the agent hears that the step went in but the send didn't.
  - They can read one part of a page on its own, and get a page's outline without its text.
  - `open_tab` and `navigate` can return the page at once.
  - `find` lists up to 20 matches, nearest names first.
  - Results are shorter, so a task uses fewer tokens.
- **Agents keep working on pages that move.** An agent's tabs keep their animations and timers running at full speed while it works, even off screen: games, timed pages and pages that draw as they go no longer stall 45 seconds after its last step. They let go once the agent is done, or after 10 minutes without a call.
  - **A tab an agent left for long enough to sleep** wakes into its page when the agent comes back to read it. Before, the read failed after 15 seconds.
- **Printing while someone else is at the wheel:**
  - **An agent's tab never prints.** A page's print button or `print()` in an agent's tab no longer opens a print dialog that freezes the page. The agent hears that the page tried to print. A crashed agent tab is refused as one, with *That tab stopped working*.
  - **While the assistant acts in your tab,** a page's own print doesn't open the print dialog either. Nothing prints, the page goes on, and the chat says *The page tried to print while the assistant acted; Chord didn't print it.* Your own Print works as always.
- **Agents' tabs keep to themselves:**
  - an agent's page never makes Chord fetch an icon from another site;
  - focus goes back where you left it after each step;
  - anything a step held back isn't sent if its tab closes;
  - a page can no longer hide what's on it from an agent, or stop its click, by naming its form fields after the browser's own properties (such as `childNodes`, `form` or `focus`).
- **The assistant types only where it can check what it typed.** In your tab, on a page that has taken down Chord's typing guard (one that rewrote itself), the assistant's typing and key presses are refused before any click goes in, with words that say why. Before, the click went in first.
- **The assistant's step rows name the page it read.** A page still loading, or one the tab moved to while you were deciding, no longer splits a task's steps into separate rows or names the wrong page. Titles with hidden or direction-changing characters are cleaned before they show.
- **The assistant lets go of a frozen page quickly.** When a page in your tab has stopped answering, the assistant now lets go of it in seconds, not over a minute or more.
- **A page that keeps showing alerts while the assistant acts no longer floods the chat.** The assistant hears each one once, with how many times.
  - **In the chat,** a repeat counts on its row, even when two notes take turns (two rows, not two hundred). Past 20 different notes from a tab since your last message, one row says how many more came, such as *480 more notes from this page*.
  - Chord's own notes (a file picker, a print, the clipboard) are never crowded out.
- **On a page with two sign-in forms side by side,** the sign-in Chord saves is the one from the form you used.
  - That holds too on sign-in pages that keep a later step's form hidden or off screen, and on pages built from web components.
- **Generated passwords are offered when they should be.** The strength check no longer overcounts a password, so a strong one is never held back.
- **A password box that shows up after the email is filled too.** When a page shows or adds its password field just after you click into the email field, Chord now sees it, so filling a sign-in puts in both.
- **Fixes:**
  - **Swipes:** a two-finger swipe between chords ends where your fingers do. Switching chords mid-swipe no longer leaves a pane behind, and turning off *Slide between chords*, or reduced motion, now turns off the slide.
  - **macOS:** a card no longer takes the keyboard unless it asks for it.
  - **Folders that loop into each other:** if saved folders ended up inside each other in a loop (from a damaged file or a sync), their tabs no longer go missing from the sidebar. Chord breaks each loop at one folder, keeps every tab where it was, and saves the repair. An Undo after an import can no longer make such a loop, and neither can dragging a folder, or an Undo putting one back, inside its own subfolder, however deep.
  - **Peek:** Ctrl+Enter (⌘↵) in Peek's page, which opens it as a tab, stops the card where it is, and Esc closes Peek wherever the focus is. A Peek whose page closes while it opens as a tab no longer leaves the window dimmed. If a proxy stops working while Peek's page opens as a tab, its address is kept as a tab that waits, like the chord's others. A link opened in Peek meanwhile opens once that's done, as a tab behind, or as a Peek if the page it came from is still in front, instead of a Peek that vanished at once.
  - **Windows:** agents connect faster.
  - **A long Pinned list:** a tab you drag lands where the drag showed it, in place and indent. That holds when you let go right after it moves, and when you hold it at the edge while the list scrolls. Before, it could land one row off, or far off after scrolling.
  - **Per-chord switches:** turning a setting on or off for one chord syncs chord by chord, so two computers no longer undo each other's. A deleted chord is cleared from these switches for good, even with sync on, and a switch you can't change is drawn solid in High Contrast.
  - **Pages can't turn off Chord's own features:** an element on a page named after one of Chord's internals can no longer turn off password fill on that page, the Player's Play after a pause, or the screenshot picker.
  - **Stop:** Stop drops a page that was still waiting to load. Stop is answered as Stop, even when the page crashes at the same moment.
- **Under the hood:** faster CI that cancels outdated runs and always runs every platform for a pull request marked ready, a sweep of unused code, and many test-only fixes for flaky tests.

## 0.15.1 · preview · 2026-11-25

0.15.0 was never published: everything in its entry below comes in this release.

- **Long tasks fold as they go.** The latest updates stay in view, earlier ones fold into *Earlier in this task (N)*, and anything waiting for you or that stopped it stays visible.

## 0.15.0 · preview · 2026-11-25

- **The assistant can click and type in your tab.** Ask it to fill in a return form, change a setting, narrow a store's results or draft a reply, and it does it in the tab on screen, with the same kinds of cards in the chat. It's on unless you turn it off, in Settings → Assistant → *Click and type on pages*.
  - **Only in the tab you asked from, and only while you leave it be.** It acts in the tab on screen when you sent the message. Switch tabs, or click or type in the page yourself, and it stops, saying what it was: *Stopped: you used the tab (a click)*. Your next message lets it go on. Alt+Tab to another app and back doesn't stop it, and neither do your answers to its cards in the chat.
  - **Its first action on a site asks:** *Let the assistant click and type on game.example?* **Always on this site**, **Allow for this chat** or **No**. Risky steps ask every time, as they do for agents. The *Send data* card has **Allow for this chat** too, for the sites it names, in that tab.
  - **Leaving the site asks, every time,** with one card that shows the whole address, query and all: *Go to wikipedia.org?* It asks too when a link on the site sends your tab somewhere else, or from a secure page to one that isn't. Going there lets it act on nothing there yet: its first click or keystroke on the new site asks that site's card.
  - **What it read elsewhere stays in the chat.** Once a chat has read another tab, your history or the archive, an image you sent, or earlier turns from before you reopened it, it shows you anything it types, in full, before it goes into the page, and asks before it goes to any address.
  - **What its click sets off is caught.** For 6 seconds after each step, a file picker isn't shown, no passkey prompt appears, no popup or new tab opens, no other program starts, a download asks first (*Save invoice.pdf from shop.example?*), and a page that changes your clipboard has it put back. The chat says each one.
  - **Downloads it sets off.** A download the assistant sets off keeps arriving while you're asked, under a name that can't run, and is deleted if you say no. It takes its own name only once you allow it.
  - **Long tasks read as they happen.** What it writes between its steps is a paragraph each, and the activity row counts repeats (*Looked at “Table 7” (69 times)*) instead of calling one tab many.
  - **A bar over the page** while it works says what it's doing, like *The assistant is clicking “Raise”*, with **Stop**. It stays on, steady, between steps. Ctrl+. (⌘.) stops it too.
  - **Your passwords stay shut away.** The password menu doesn't open when it moves to a field, and doesn't take its Enter.
  - **An agent's tabs:** the assistant reads one only when it's on screen or you attach it, and never acts in one.
  - **What it can't hold back:** a page's live connection (a game's moves, for one), a shared worker's requests, what a page sends more than 1.5 seconds after a step, a copy made inside a frame (the chat says to check your clipboard), and a print dialog the page opens (the step stops there, and nothing prints without you). Nor what a page saves or sends on its own later, after the step is over.
- **Agents can click and type, not just read.** An agent you've let in can now click buttons and links, type in fields, choose from a list, press keys like Enter and Tab, go to an address and go back, all in its own tabs. Chord gives it an outline of the page, so it names what it acts on instead of guessing at a picture.
  - **You say yes for each site.** An agent's first action on a site shows a card: *Let Codex click and type on shop.example?*, with what it wants to click. **Deny**, **Allow for now**, or **Always on this site** for an agent you always allow. Settings → Agents lists those sites under the agent, with **Remove**.
  - **Risky steps ask every time.** Before it submits a form, places an order, sends, deletes, signs in or out, or creates an account, a card says what it's about to click and what goes with it: the fields you filled, the option you chose and the boxes you checked, by name, never what's in them. **Show me** points at it on the page, and **Allow** is red for paying and deleting.
  - **What a click sends waits for you.** While a step runs and for 1.5 seconds after, anything the page sends with data in it is held for one card: *Send data to mail.example?* Loading a page and reading go on as usual. Reports a page sends to count visits are dropped, not asked about.
  - **Never passwords, codes or card numbers.** Those fields aren't offered to it.
  - **Your hand comes first.** Close an agent's tab with its × or a middle-click, as you would your own. Reloading it, going back or forward, or typing an address there pauses the agent at once, and anything it was about to send isn't sent. Alt+Tab to another app, or a Shift or Ctrl held on its own, doesn't.
  - **Pages that redraw themselves.** When a page swaps a button for a new copy between the outline and the click, Chord finds the same button again. If it can't tell which one, or the button changed, it refuses. A new tab's first outline waits for a page that draws itself after it loads.
- **Agents are faster on pages, and use fewer tokens.** An agent can wait for something to appear on a page instead of checking again and again, take several steps in one call, and hear only what changed after each one. A form costs it about 86% fewer tokens than before, a page that changes on a timer about 21% fewer, and a long list about 14% fewer.
- **Windows updates install while an agent is connected.** An agent's connection to Chord could keep running after Chord closed, and the update then failed with *Chord cannot be closed*. Setup now ends it, and the agent connects to the new Chord on its next step. If an update still can't replace Chord's files, Chord says why the next time it opens.
- **Filling a form:** whether the form was filled is said by the fill card alone; the assistant's reply no longer guesses.
- **Fixes:** on Windows, a download you allowed no longer stays half-finished under its pending name when Windows checks the new file a moment too long. On macOS, coming back to Chord gives your page the keyboard again. A page with no title of its own shows its site, in your tabs and on the assistant's cards, never the title of the page before it.
- **Electron 45.5.0.**


## 0.14.1 · security · 2026-11-24

- **Security: Chromium fixes from Electron 45.4.1.** Chord now runs Electron 45.4.1, which brings security fixes from Chromium, V8, ANGLE, Dawn, FFmpeg and PDFium. Update as soon as you can.

## 0.14.0 · preview · 2026-11-22

- **Agents: the AI agents you run can use Chord.** Claude Code, Codex and Antigravity can open and read pages in Chord for you. Turn it on in Settings → Agents, then copy the line for Claude Code or Codex into your terminal, or press **Add to Antigravity** (Undo puts its settings back).
  - **You say yes first.** An agent's first try shows a card: *Claude Code wants to use Chord*, with the program that started it and its folder. **Deny**, **Allow once** or **Always allow**. Chord goes by the name the agent gives, so Settings → Agents lists every agent you've let in, with **Remove**.
  - **Tabs of its own.** An agent works in an Agent section below your tabs, kept in memory only. While it works on a tab, a bar over the page says so, with **Stop**. A key you press in its tab pauses it, and Ctrl+. (⌘.) stops every agent. When it's done, a toast asks *Keep these tabs?*
  - **Your tabs only when you share them.** *Share with Claude Code* in a tab's menu lets it read that tab, never change it, until you stop sharing, close the tab, or the tab leaves that site.
  - **Never your passwords.** Agents never see your vault or a site you keep private. They connect only from your own computer, never over the network.
- **Faster start with lots of tabs.** Finding each tab's icon at launch is now spread out in small steps, so a big profile no longer holds Chord's window for a moment.
- **Release builds are checked harder:** pinned build tools, a signature check on a Windows helper, and Electron's security switches confirmed on every build.

## 0.13.1 · security · 2026-11-21

- **Security: the assistant keeps away from sites you never let it read.** If a tab it was about to read was redirected, or moved to another page while you were answering its card, to a site on your *Never read* list, the assistant could read that site after all. It now checks again after the page loads and after reading, and refuses. Update as soon as you can.
- **Peek moves and resizes.** Drag Peek by the empty part of its bar to move it, or drag an edge or corner to resize it. It stays inside the window, and a double-click on its bar puts it back in the middle. The next Peek in that window opens where you left it, until Chord quits.
- **New profiles start faster.** A brand-new profile's database is set up in one step instead of two dozen, which is quicker on Windows in particular.
- **No pause while extensions install or update.** Checking, unpacking and setting up an extension now happens away from Chord's window, so a big extension no longer freezes it for a moment, including during the updates Chord checks for every few hours.
- **Smaller fixes:** sync passphrases never appear in error logs; the Linux sign-in terminal for the assistant tries the next terminal app when the first isn't installed; and the Flatpak now includes every license file.

## 0.13.0 · preview · 2026-11-20

0.12.0 was never published: everything in its entry below (importing and exporting passwords, the password generator, sign-up and change-password forms, and 0.11.1's sign-in box) comes in this release.

- **Passwords on harder sign-in pages.** More of the sign-ins you actually meet now get the menu, the fill and the save card.
  - **Two-step sign-ins save.** When the email comes on one step and the password on the next, the save card has both. The password step's menu lists that account first.
  - **Sign-ins with no new page.** When a site signs you in without loading a new page, Chord waits a moment for it to settle before calling the sign-in good. Press Save in that moment and the card says *Saving…* until the site has had its say. If the site turns the password down after all, nothing is saved: *The site didn't accept that password, so Chord didn't save it.* A generated password is marked confirmed only then too.
  - **Sign-in buttons that aren't buttons.** A *Next*, *Continue* or *Sign in* that's only styled text counts as the submit, when its words fit the form. *Sign back in* and *Sign in to view your account* count too.
  - **Fields inside a page's own components** (open shadow roots) fill and save as any other field.
  - **Sign-in forms in a frame from the same site** fill and save. A frame from another site, or a sandboxed one, still gets nothing.
  - **Google, Microsoft, Okta and Auth0.** Chord knows where their sign-in fields and buttons are, so a small redesign doesn't lose them; Google's *Next* now saves your email for the password step.
  - **A code typed after the password.** A few sites take a 6-digit code typed right after your password. On those (Apple's list), the first save leaves the code off and says so: *This site takes a sign-in code after the password, so Chord left off the last 6 digits.* **Keep them** saves it as you typed it. The eye shows exactly what will be saved, and a password you already have is never shortened.
- **No more "Today".** The tabs below Pinned are now simply unpinned tabs. Peek's button says *Open as tab*, the command is *Clear unpinned tabs* (searching "today" still finds it), and Settings says *Archive unpinned tabs after*. Nothing about how they behave has changed.
- **Generated passwords never use look-alike characters** (`0 O o 1 l I |`), even when a site's rules are tight. When a site's rules leave too little room without them, the password is made longer; when it can't be, it's offered as it is and called weak.
- **The sign-in box closes with its request.** If the page that asked for it removes the frame or stops loading, the box goes too. A held Enter or Space can no longer answer it before its half-second delay ends.
- **Peek, right after Chord starts.** In Peek's first moments, Ctrl+W (⌘W) closes it, reload and back act on its page, and the password menu shows over it.
- Not there yet: sign-in forms in another site's frame, and a component's own button submitting a field outside any form.

## 0.12.0 · preview · 2026-11-17

0.11.1 was never published: its changes come in this release.

- **Bring your passwords in.** Settings → Passwords → *Import…* reads a CSV you've exported from Chrome, Edge or Brave, Firefox, Safari or Apple Passwords, Bitwarden or 1Password. Another manager's file works too when its columns have the usual names. Not there yet in 0.11.0, it's here now.
  - **A preview first, before anything is written:** what's new, what you already have, and what's different from yours. Where a password differs, yours is kept unless you take the file's, all at once or row by row.
  - **Rows left out are listed**, each with its row number and why: no address, an app's address, no password, too long.
  - **One-time codes** in the file are never kept, and the preview says how many there were.
  - **Undo** takes the import back, from the card or the toast. A password you've changed since stays as you left it.
  - Chord reads only the file you chose, never another browser's own store. While the vault is locked, the preview waits for you to unlock it; with no vault yet, *Import* asks for its first passphrase.
- **Take your passwords out.** Settings → Passwords → *Export…* asks for your passphrase, as *Show* does, then writes them as:
  - **a CSV** in Chrome's shape, which every password manager reads. Its row says *Anyone with the file can read your passwords.*
  - **a Chord file, encrypted** with a passphrase of its own, which can't be the one your passwords are locked with.
- **Passwords in Chord's own file, only when it's encrypted.** Settings → Your data's encrypted export can carry your passwords, and importing that file brings them in with the same preview, keeping yours where they differ. A plain file never carries them, and sync still never does.
- **A strong password, made for you.** On a sign-up or change-password form, the menu under the new password's field starts with *Use a strong password*: 20 characters of letters, digits and `-`, with no look-alike characters. ↻, or Ctrl+Shift+K (⇧⌘K), makes another.
  - **Site rules take precedence.** The field's own rules come first, then Apple's list of rules for well-known sites, then the field's length limits. The menu says when they shaped it: *Letters and digits, 12–16, as this site asks*.
  - **A site whose rules only allow a weak password** gets *Use a password this site allows*, the strongest it takes, with its limit in words.
  - **Saved the moment it's filled**, so a sign-up that goes wrong never loses it. It's *Not confirmed* until a sign-in with it works. In the menu, an unconfirmed password shows for a day; in Settings → Passwords it stays until you delete it.
  - Private windows get no generator, since they never save.
- **Sign-up and change-password forms save too.** A sign-up with a password you typed gets the save card. A change is matched to your saved account by the current password the form asks for; when none or several match, the card asks which account you changed, or saves it as new. Filling an account into a change form fills only its current password, and leaves the new one to you.
- ***Change password on the site*** in Settings → Passwords opens the site's own page for it, on `https` only.
- **From 0.11.1, never published:**
  - **Passwords in the browser's own sign-in box**, the one a site or router shows before its page. It opens filled with the account you saved for that address, and nothing is sent until you press Sign in. Tick *Remember* to save or update its password. A password saved from the box fills only the box, and a proxy's box never uses the vault.
  - **More sign-in pages fill:** a password step showing the email from the step before, one swapped in where the email was, a first step whose password field isn't shown yet, a sign-in form beside a sign-up form, and a "Log in or sign up" page.
  - **Peek opens right after Chord starts.** A link from a pinned tab, clicked in Chord's first moments, no longer loads out of sight.
- Not there yet: sign-in forms inside another site's frame, and saving on sign-up forms with no `<form>` around them.

## 0.11.1 · preview · 2026-11-17

- **Passwords in the browser's own sign-in box.** The box a site or router shows before its page (HTTP sign-in), not there yet in 0.11.0, now works with your vault.
  - **Filling.** The box opens filled with the account you saved for that address, its password hidden, and nothing is sent until you press Sign in. With several, pick one from its list. While the vault is locked, the box offers *Unlock passwords*.
  - **Saving.** Tick *Remember* and sign in: once the page opens, the password is saved, or updated, with Undo on the toast. A wrong password isn't saved. The first password you save chooses the passphrase, as in a page's form.
  - A password saved from the box fills only the box for that exact address and its realm, never a page's form, and a form's never fills the box. Settings → Passwords shows the realm under the site.
  - **A box for a frame inside another site's page** says so, and isn't filled: pick the account to sign in.
  - Its buttons wait half a second after the box shows, so a page can't slip it under your click.
  - A proxy's box never uses the vault. Private windows fill the box, and never save.
- **More sign-in pages fill.**
  - A password step that shows the email from the step before fills the password, instead of filling nothing.
  - A sign-in that swaps its password step in where the email was, with no new page, gets the menu on the password.
  - A first step whose password field is on the page but not shown yet fills your email, instead of nothing.
  - A sign-in form beside a sign-up form on the same page fills, instead of being taken for the sign-up.
  - A "Log in or sign up" page with one email field is read as a sign-in's first step, so the menu fills your email there.
- **Peek opens right after Chord starts.** A link from a pinned tab, clicked in Chord's first moments, loaded out of sight and no Peek showed. It's been so since Peek came.

## 0.11.0 · preview · 2026-11-16

0.10.2 was never published: its update comes in this release.

- **Passwords, built in.** Chord keeps your passwords in a vault on this computer, locked with a passphrase only you know. Chord can't get it back for you: forget it and the vault can't be opened, though *Start over* in Settings → Passwords begins a new one.
  - **Filling.** Click into a sign-in field and a menu under it lists your accounts for the site: pick one with ↓ ↑ and Enter, or a click. The page never sees those keys, and nothing is filled until you choose. While the vault is locked, the menu offers *Unlock passwords*.
  - **Saving.** After a sign-in that worked, a card offers to save the password, or to update the one you have. The first password you save chooses the passphrase. Closed the card too soon? The key beside the address brings it back for a few minutes. *Never for this site* stops it asking there.
  - **Locking.** The vault locks each time Chord starts and after 30 minutes unused (*Lock after*, in Settings → Passwords), or at once with *Lock now*. *Keep unlocked on this computer* lets your system keep it open for you instead; it's off unless you turn it on, and isn't offered on Linux without a keyring.
  - **Settings → Passwords** lists them to search, show, copy, change or delete, with Undo. Showing or copying asks for the passphrase again after 5 minutes, and a copied password leaves the clipboard after a minute. Windows' clipboard history still keeps it, so copy sparingly there.
  - **A switch for each chord**, under *Offer to save and fill passwords*. In a chord where a password manager such as Bitwarden or 1Password is installed, Chord's stands aside, and that chord's switch says why. Turn it on there to have both.
  - **Private windows** fill from the vault, and never save.
  - **Your passwords stay on this computer.** Sync and Chord files never carry them.
  - **When Chord can't tell where a form's password goes**, it fills nothing and says so, rather than half the form.
  - Not there yet: importing and exporting passwords, a password generator, the sign-in box a site or proxy shows before its page (HTTP sign-in), and sign-in forms inside another site's frame. Sign-up and change-password forms come with the generator.
- **Huge sidebars stay quick.** With 5,000 pinned tabs and 30,000 bookmarks, opening, closing, pinning, moving or renaming a tab now takes about a millisecond, well under a frame; in 0.10.1, closing one took over a second. Deleting a chord, or its Undo, takes about 30 ms.
- **A long Pinned scrolls on its own.** Pinned stops at half the sidebar and scrolls, its lower edge fading while there's more below, so Today always has the rest. Before, a Pinned taller than the window ran under the chord switcher, hid Today, and its last tabs couldn't be reached. A Pinned that fits looks as it did, and each chord keeps where you'd scrolled.
  - With 5,000 pinned tabs, switching to their chord no longer stalls for about 2 seconds, and Chord's window is ready in less than half the time.
- **Dropdowns are readable in a dark chord** when your system is light. Their lists came up white, with text too pale to read, in Settings and elsewhere.
- **Security.** Updates Electron to 45.3.2 (Chromium 156.0.8078.100), which fixes security issues in Chromium and the components it uses. Update as soon as you can.

## 0.10.2 · security · 2026-11-16

0.10.1 was never published: its update comes in this release.

- **Security.** Updates Electron to 45.3.2 (Chromium 156.0.8078.100), which fixes security issues in Chromium and the components it uses. Update as soon as you can.
- **Thousands of pinned tabs stay quick.** Closing, pinning, moving or renaming a tab, deleting a chord and Undo no longer slow down as Pinned grows: with 5,000 pinned tabs, closing a tab went from about 170 ms to under 8.

## 0.10.1 · security · 2026-11-15

**Security.** Updates Electron to 45.3.2 (Chromium 156.0.8078.100), which fixes security issues in Chromium and the components it uses. Update as soon as you can.

## 0.10.0 · preview · 2026-11-12

- **Back, Forward and Reload sit beside the address** on Windows and Linux. With the sidebar showing, they're at its top right, next to the address, instead of beside the sidebar button. Settings → Appearance → *Keep Back, Forward and Reload beside the address* puts them back.

## 0.9.1 · preview · 2026-11-09

- **Clicking outside the address bar closes it** on Windows and Linux. Before, a click on the strip beside it dragged the window instead.
- **Ctrl+L after hiding or resizing the sidebar** opens the address bar over the address on Windows and Linux, rather than where the address had been.

## 0.9.0 · preview · 2026-11-09

0.8.1 was never published: its reload button on tabs and the ⌘L fix below come in this release.

- **Favorites for each chord.** A Favorite can be one chord's own or in every chord. Right-click one: *Only in Work* or *In every chord*. A new one belongs to the chord you add it in; the Favorites you have stay in every chord. Deleting a chord takes its own Favorites, and Undo brings them back.
  - Sync and Chord files carry it. An older Chord on another of your computers shows every Favorite in every chord until it's updated.
- **⌘L / Ctrl+L with the sidebar hidden** now opens the address bar exactly over the address, instead of 4 px lower.

## 0.8.1 · preview · 2026-11-09

- **Reload a tab from the sidebar.** Point at a tab and a reload button shows beside its ×: it reloads that tab without switching to it. Turn it off in Settings → Appearance → *Show a reload button on tabs*.
- **⌘L / Ctrl+L opens the address bar at the top of the window** on Windows and Linux with the sidebar showing, where the address is, rather than over the sidebar. Clicking an address edits the one you clicked.

## 0.8.0 · preview · 2026-11-06

- **Netflix, Spotify and the other services that need Widevine play right in the tab, on Windows.** With Chord Player 0.2, which Chord updates to by itself, the page plays where the tab's page would be: no second window. It moves and resizes with Chord's window, minimizes with it, and stays out of the taskbar and Alt+Tab.
  - Switch tabs or chords and it hides; come back and it's there.
  - When the command bar, Peek, a preview or the sidebar slides over it, a still picture of the page stands in until they close. Netflix's may be black: protected video can't be pictured.
  - Chord's shortcuts work from inside it: Ctrl+T, Ctrl+L, Ctrl+W, Ctrl+Tab.
  - The tab is the player now: closing the tab, or leaving the service's page, closes it.
  - On macOS and Linux it keeps its window of its own.
- **Chord Player's files are all code-signed on Windows**, its DLLs as well as the app, as Chord's are.
- **Now playing:** a video you paused just after it started, then left for another chord, no longer stays on the card for a minute.

## 0.7.0 · preview · 2026-11-06

- **Riff no longer has a name.** It's the assistant button now: the same icon and the same shortcut (⌘/Ctrl+E), in Settings → Assistant. Your chats and settings are all still there. Search your chats in the command bar with `@chats`.
  - An older chat's next message continues from a summary of it, as after switching between Claude Code and Codex.
  - Export files and sync folders from 0.6 still bring your chats, but not the assistant's settings or the styles it wrote for Effects. If you sync, update Chord on each computer.
- **Chord Player**, the companion app that plays Netflix, Spotify and the other services that need Widevine:
  - Install it from Settings → General → Chord Player, as well as from a service's page.
  - Chord notices a newly published version without a restart.
  - *Back to Chord* and *Back to the player* now bring the other window forward on Windows.
  - Uninstalling Chord on Windows removes Chord Player too.

## 0.6.1 · security · 2026-11-05

**Security.** Updates Electron to 45.2.3 (Chromium 156.0.8078.80), which fixes security issues in Chromium and the components it uses. Update as soon as you can.

## 0.6.0 · preview · 2026-10-31

- **Duet is now Riff.** Same panel, same shortcut (⌘/Ctrl+E), same settings, and your chats are all still there; only the name changed, since Anthropic's new Claude Duet is something else.
- **Bring a Chord file back**, in Settings → Your data → *From a Chord file*: an export from this computer or another. Before anything changes, Chord shows what it would bring: what's new, and what's newer than yours. It adds what's missing and updates what's older, and never removes anything. One Undo takes all of it back.
  - Into a new Chord it's a restore: everything comes in, settings too, in place of the chord Chord started with.
  - Into a Chord you use, your settings stay as they are unless you turn on *Settings from the file*, which names each change first. History, Riff chats and Effects each have a switch.
  - A file is treated as untrusted: tabs don't load until you open them, every site's Effects are checked again, sites you'd allowed to use your camera, microphone or location ask again, and Riff chats send nothing anywhere until you write in one.
- **Sync your setup between your computers**, in Settings → Your data → *Sync*, through a folder you already sync: iCloud Drive, Dropbox, OneDrive or Syncthing. Your chords, pinned tabs and folders, Favorites, themes, settings, link routes and Effects stay the same on each computer. History, Today tabs, Riff chats, page zoom, site permissions and proxies stay on each one.
  - Pick the folder, and choose a passphrase. Everything Chord puts there is encrypted with it, and you type it once on each computer. Lose it and the synced copy can't be opened; what's on each computer stays, and *Start over* syncs it again under a new one.
  - On another computer, pick the same folder and enter the passphrase. A new Chord takes your synced setup; one with chords of its own asks whether to use the synced setup (with Undo) or keep both.
  - A change on one computer reaches the others a few seconds after your sync app delivers it. If two computers change the same thing, the later change wins; changes to different things both stay. A computer whose clock is wrong can't make your changes lose to it.
  - A chord deleted on another computer never takes this computer's Today tabs or the tabs you have open: they move to another chord, a message says where, and Undo brings the chord back.
  - Settings lists your computers. Remove one or turn sync off, each with Undo first, pause it, or change the passphrase. Your data on each computer stays whatever you do.
  - What comes from the folder is treated as untrusted, as a file is: tabs don't load until you open them, Effects are checked again, a chord never changes its sign-ins or proxy, and sync never carries permissions or Riff chats.

## 0.5.0 · preview · 2026-10-26

- **Export everything in Chord to one file**, in Settings → Your data: your chords, pinned and Today tabs, folders, Favorites, themes, settings, link routes, Effects, and if you like, your history and Duet chats. Keep it as a backup, read it, or bring it to another computer.
  - It's plain text anyone can read (JSON Lines), and [docs/data-format.md](docs/data-format.md) says what every line means, so it never depends on Chord.
  - Or turn on **Encrypt with a passphrase**: at least 12 characters, or *Suggest one* for five random words. Chord remembers the switch, never the passphrase, and can't open the file without it.
  - Passwords, cookies, extensions, downloads, the archive, private windows and what you typed into pages never go in.
  - Bringing a file back into Chord comes next, then sync.
- **Settings → Import is now part of Settings → Your data**, as *From another browser*. It works as before.

## 0.4.0 · preview · 2026-10-26

- **Duet fills in forms you ask it to**, on the tab you're on: "fill this in with my work address", say. It reads what the form asks for, never what's already typed in it, and shows each field with the value it suggests in a card in its panel, where you can change a value or leave a field out. Nothing goes into the page until you press **Fill**, and Chord never sends a form: you press the page's own button. Undo puts every field back.
  - It never fills passwords, payment details, one-time codes or hidden fields, and says which ones it left for you.
  - It follows what you've let Duet read: never in a private window, on a site you said Duet may never read, or when Duet is set to read nothing.

- **Proxies:** one for every chord, or one for a chord of its own. In Settings → Privacy → Proxy, choose the system's (as before), none, a proxy server (HTTP, HTTPS or SOCKS5) or an automatic configuration file. Private windows and Chord's own requests, like update checks, use it too.
  - A chord can have its own, from Settings, its right-click menu or the command bar. It comes with the chord's own sign-ins, so a chord that shares yours is signed out of sites, and Chord says so before it does it. Undo puts both back.
  - Nothing goes out the old way: a page waits until its proxy is set, connections opened before a change are closed, and video calls can't go around it. A proxy that's down shows why in the tab, and the page doesn't load without it.
  - If an HTTP proxy asks for a password, Chord asks you over the page and forgets it when you quit. Chord can't sign in to a SOCKS5 proxy that needs one.

- **What Duet can read is one button at the top of its panel**, saying what the chat does now (*Reads this tab*, for example). It opens the four choices, each with what it lets Duet read. The row of four buttons it replaces didn't fit the panel.

- **Fixed: Effects not coming back after reloading a busy page.** On a site that keeps the page busy as it loads, like Reddit, an Effect could stop showing after a reload, though the card still said it was on. Chord stopped waiting for the page to take the styles, and took them out when they arrived late. Now they stay.

## 0.3.0 · preview · 2026-10-25

- **Choose what Duet can read**, in Settings → Duet, from least to most:
  - **Nothing:** Duet only sees what you type. It gets no way to read your tabs, pages, history or Archive, nothing can be attached, and no chat can change that.
  - **Ask every time:** nothing goes with your messages unless you attach it, and Duet asks before reading any page.
  - **The tab you're on** (the default, which was called *Ask first*): the tab on screen goes with each message, as *Reading example.com*. Remove it and Duet asks first.
  - **Tabs in this chord** and **All your tabs**, as before. Each chat can pick these from the top of Duet's panel; *Nothing* is only set in Settings.

- **The hidden sidebar stays hidden until you bring it back:** click its button or press Ctrl+S (⌘S on macOS). It no longer slides out when the pointer reaches the window's edge. If you liked that, turn on Settings → Appearance → *Show the sidebar when you point at the window's edge*: pointing at the edge, or resting on the sidebar button, then slides the sidebar in over the page, looking just as it does when it's showing.

- **Fixed: tabs losing their site's icon.** A tab could drop to the letter tile when a page named no icon, its icon failed to load, or a navigation never arrived (a download, a cancelled link): sites that update their pages in place, like YouTube, did it most. A tab now keeps its site's icon. On a site Chord already has an icon for, it shows at once.

- **Fixed: extension buttons showing a puzzle piece.** An extension that draws its own button icon, like Tampermonkey, showed Chord's puzzle piece instead. Its icon shows now, and if an extension sets one Chord can't read, its button keeps the extension's own icon.

- **Effects:** restyle a site your way, in place of Arc's Boosts. Open them from the page's right-click menu (*Effects for this site…*) or the command bar, then:
  - write your own CSS, which applies as you type;
  - hide an element: click it on the page, and it stays hidden on the site's other pages too;
  - turn on a preset: *Reading width*, *Dark* for a site that has no dark mode, or *No sticky bars*, which lets headers scroll away and hides cookie banners;
  - or ask Duet: your Claude Code or Codex app writes the styles from an outline of the page. It never sees a private window, a site you said Duet may never read, or what's typed in a form.
  - Each one has its own switch, so you can turn one off without losing it. Duet's styles can be renamed and their CSS edited in the card, and a hidden element's selector narrowed when it hid too much.
  - **Dry/Wet** takes a site's Effects off at once and puts them back (Ctrl+Shift+E, ⌘⇧E on macOS), and Settings → Effects does it for every site. A site with Effects shows a button beside its address.
  - Effects never load anything: whatever in a stylesheet would fetch a file is left out before it's used, and Chord says what it left out. They're styles only, never scripts, and they stay on this computer. In a private window, what you change lasts until the window closes.
  - The CSS parser Effects use is MIT-licensed; its notice ships with every build.

- **Developer tools in the window:** F12 (⌥⌘I on macOS) now opens a tab's developer tools beside the page, on the right, as Chrome does, instead of in a separate window.
  - Drag the edge between the page and the developer tools to resize them. Their header moves them to the bottom (and back), pops them out into a window of their own, or closes them. In that window, *Dock in the window* puts them back. Ctrl+Shift+D (⌘⇧D) inside them does both.
  - Chord remembers the side and the size, and whether you like them in a window.
  - Each tab keeps its own: switch tabs and you see that tab's, or none. Closing the tab closes them, and a tab with them open doesn't go to sleep.

- **Opens faster:** the window is ready to use about a tenth of a second sooner. Chord now waits until the first page has loaded to tidy up old data and to look for Claude Code and Codex, and the command bar loads just after the window first appears.

- **Easier on your battery:** on battery, tabs you haven't looked at sleep after 15 minutes instead of an hour, and the Now playing card checks a playing tab every 15 seconds instead of every 5. Chord also no longer wakes every 30 seconds when there's nothing to save. *Sleep tabs you're not using* in Settings → General turns sleeping off, on battery too.

## 0.2.1 · preview · 2026-10-25

- **Signed for Windows:** the installer and Chord itself are signed by Austin Naremore, through Microsoft's Artifact Signing, so Windows shows who made them. SmartScreen may still warn about the first few signed releases until it knows the publisher. Once you're on this version, Chord installs only updates signed by the same name. Mac builds aren't signed yet.

- **Fixed: dragging a tab onto the page to split it.** In 0.2.0 a dragged tab showed as a strip across the middle of the window. Letting go over that strip could show the tab you were dragging instead of splitting, and then there was nothing to split it with. A dragged tab now stays a row under your pointer.

- **Tab and chord switches are smoother:** the highlight slides to the new tab without making the sidebar measure itself mid-switch.

- **Pages open sooner from the command bar:** while you type, Chord connects to the site you're about to open, so it starts loading the moment you press Enter.

- **Videos stay in their tab** when you switch away: popping out by themselves is now off, and turned off once for everyone. Pop one out from Now playing in the sidebar, or turn it back on in Settings → General → *Pop out playing videos when you switch away*.

- **Updates install themselves** on Windows and with the AppImage, from the next version on. Chord downloads a new version in the background, checks that it's signed by Chord's update key, and offers *Restart to update*; it also installs when you quit. This is the last version you install by hand there. On macOS, and with the `.deb` and `.rpm`, Chord still says when a new version is out.
  - **Smaller downloads:** only what changed, often well under 1 MB instead of the whole 130 MB installer. The installer you download from the release page is about 11 MB larger for it.

- **Counts on tabs** also come from a site's background worker, so a message that arrives while the tab sleeps can show when it wakes. A site open in two tabs counts once on Chord's icon.

## 0.2.0 · preview · 2026-10-25

- **Ads and trackers blocked** by default, in every chord and in private windows, with EasyList and EasyPrivacy. The empty spaces ads leave behind are hidden too.
  - Pages are checked against the lists on your computer; nothing about the sites you visit is sent anywhere. Chord fetches fresh lists from easylist.to every few days, which sees your IP address when it does. Google-free mode doesn't change any of this: the lists aren't Google's.
  - Turn it off for one site from the page's right-click menu (*Block ads on this site*), with Undo, or list sites in Settings → Privacy, where the switch for everything is too. A private window's exceptions are forgotten with it.
  - Extensions keep working beside it: uBlock Origin Lite and others block as before.
  - Licenses: blocking uses Ghostery's adblocker engine, under the Mozilla Public License 2.0, and the EasyList lists, under the GPL-3.0 (or CC BY-SA 3.0). Their notices ship with every build.
- **Import from other browsers:** bring your bookmarks, history and open tabs from Chrome, Edge, Brave, Firefox or Safari, in first run or Settings → Import.
  - Chord shows what a browser holds before anything comes across, and you say where each top-level folder goes: a new chord named after it, or a pinned folder in a chord you have. The bookmarks bar's own links can become Favorites.
  - Firefox's open tabs land in a chord's Today. Chrome, Edge and Brave keep theirs, since their files can't be read reliably.
  - History comes in with every visit, so the command bar ranks those pages as if you'd always used Chord.
  - Big imports stay smooth and show their progress, and Undo takes all of it back, history included.
  - Chord reads copies of the other browser's files and never changes them. It never copies passwords, cookies or extensions; your password manager can bring passwords across.
  - Safari needs Full Disk Access, and Chord says where to turn it on.
- **Reader view:** on a page that reads as an article, the book beside the address (or F9, ⌥⌘R on macOS) shows just the article, in Chord's typeface and your chord's colors, without the site's layout, ads or scripts. Esc brings the page back, where you were.
  - Make the text bigger or smaller, pick a serif, a narrower or wider column, or Light, Dark or Sepia colors; Chord remembers them for every page.
  - Pictures show as they do on the page, signed in as you are there; links go where they would from the page.
  - It works in private windows too, and keeps nothing of what you read.
  - It uses Mozilla's Readability, under the Apache License 2.0; its notice ships with every build.
- **Media controls:** a tab playing sound shows a speaker on its row; click it (or press Ctrl+M, ⌃M on macOS) to mute the tab, and it stays muted after it sleeps or Chord restarts.
  - Leave a tab while it plays, in any chord, and a Now playing card at the bottom of the sidebar shows what it is (with the track and artist when the site says), with play and pause, mute, picture-in-picture for videos, and a way back to the tab. A tab that starts playing on its own in the background just gets its speaker.
  - Several playing: the newest in full, and a row for each of the others with its own mute and play and pause, and picture-in-picture for videos, so you choose which one is popped out.
  - Play and pause work with Twitch, SoundCloud and Bandcamp's own players too.
- **Share a single tab:** when a site asks to share your screen, Chord's picker lists your tabs first. Only that page goes out, with its sound, which you keep hearing; it keeps working while you look at another tab. On macOS 15 and later, and on Wayland, *Screen or window…* opens the system's own picker for the rest.
  - **Presenting mode** starts by itself while a page shares, and with Ctrl+Shift+P (⌘⇧P on macOS) when another app like Zoom or Teams shares Chord: history in the command bar, hover previews, websites' notifications and Chord's own notes stay hidden until it ends. A card in the sidebar says it's on, and turns it off. Settings → General can hide the sidebar while you present, too.
  - What's shared is outlined in red: the shared tab's frame, or a window that's being shared. The shared tab's row has its own Stop.
- **Duet reads whole pages** on sites it used to read only part of: Substack newsletters (just their footer before), MDN and BBC News among them, and a long page's top after you've scrolled down.
- **Streaming services that need Widevine** (Netflix, Spotify, Disney+, Prime Video, HBO Max, Hulu, Apple Music and TV, Peacock, Paramount+, Tidal) say so when you open them, since Chord can't play them yet, with a button to open the page in Chrome, Edge, Firefox, Safari or Brave if you have one.
- **Chord Player** will play them, in a window of its own, from that notice: *Install Chord Player* the first time (about 125–160 MB), then *Open in Chord Player*. It comes in its own release, without another Chord update; until it's out, the notice offers your other browsers.
  - It's a small companion app with Widevine, on castLabs' build of Electron. Chord itself stays on the standard engine, which gets security fixes first. The player shows only those services' pages, and every other link opens in Chord.
  - Its bar wears your chord's colors, with Back to Chord. On Windows it shares Chord's taskbar button.
  - The tab you came from stays, saying the page plays in Chord Player, with a way back. The Now playing card shows what plays and controls it, as it does for tabs.
  - It installs for you alone (no admin prompt) and updates itself in the background. Chord checks every download against a signature before unpacking it, and keeps the previous version until the new one starts.
  - Settings → General → Chord Player shows its version and removes it, with its sign-ins.
  - It isn't offered in private windows, or in Google-free mode, since Widevine comes from Google. On Linux, some services play only in lower quality, or not at all.
  - Sign in to each service once in the player: your password manager's browser extension doesn't run there, but its desktop app or a code by e-mail does.
- **Signing in to Google works again**, where it said "This browser or app may not be secure". On Windows, the passkey dialog no longer pops up by itself each time you click a sign-in field; choose the site's passkey option when you want one.
- **Passkeys on a security key** sign in on every OS. When the key holds more than one for a site, Chord asks which.
- **Search by image:** paste or drop an image into the command bar to search Google Lens or Bing by it (your engine's own; Google Lens, clearly named, when yours can't search by image; Bing in Google-free mode).
  - Or ask Duet about it, with your words as the question.
- **Counts on tabs:** a site that counts your unread messages (Telegram, WhatsApp, Slack) shows the number on its tab, on its Favorites tile, on a closed folder, and as a dot on its chord. Chord's icon adds them all up. Such tabs stay awake so the count stays current. Hide a site's from its tab's right-click menu, or all of them in Settings → General.
- **Duet makes images with Codex:** ask for one and Codex makes it with its own image tool, within your plan's limits. It shows in the chat with Copy and Save, and is deleted with the chat, Codex's own copy too. Claude can't make images; when you ask it, the reply offers **Make it with Codex**. Settings → Duet → *Codex can make images* turns it off.
- **Duet names tabs by their titles,** not "t1"; a tab it mentions is a button that takes you there.
- **Duet sees images:** a screenshot's toast, and your recent screenshots, have Ask Duet, which puts the picture in Duet's chat. Up to four go with a message, kept with the chat and deleted with it.
- **Screenshots, built in:** press ⌘⇧2 (Ctrl+Shift+2) and click an element, drag an area, or take what's on screen or the whole page. It's on your clipboard at once; Save puts it in Downloads, and your recent screenshots wait in the downloads panel (a private window's only until it closes). Based on Screenboard.
- **Peek** gets the sign-in box too, when a site in it asks for a username and password.
- **Link routes for part of a site:** `github.com/acme` can go to Work while the rest of GitHub goes elsewhere (Settings → General → Link routes).
- **Low on memory,** tabs you haven't looked at in 5 minutes go to sleep, instead of after an hour.
- **Smoother:** collapsing and docking the sidebar and opening Duet take half the time per frame they did with many tabs, and dragging through a long Today list no longer stutters.
- **Sturdier start:** if the disk is busy for a moment as Chord opens your saved tabs, it tries again instead of opening no window.

## 0.1.0 · preview · 2026-10-24

The first public preview: a calm, colorful browser for people leaving Arc. Builds aren't code-signed yet: see [Try the preview](README.md#try-the-preview) for the first-launch steps on each OS.

**Chords.** Each set of tabs is a *chord* with its own name, icon and colors. Switch with ⌘1–9 / Ctrl+1–9, the switcher, or a swipe. Pick from built-in themes or make, share and import your own. A chord can keep its own sign-ins.

**The sidebar.**
- Pinned tabs and folders, Today tabs, and Favorites shared by every chord.
- Drag to reorder, pin and unpin; resize the sidebar.
- Collapse it to a minimal bar that peeks back in from the edge.
- Hover a pinned tab or folder for a preview.
- Closing and clearing come with Undo.

**The command bar.** ⌘T / Ctrl+T finds open tabs, history, the archive and actions. It ranks like Crest's and learns what you pick. It also offers inline completion, search suggestions, site keywords (`yt`, `gh`, `wiki`, …) and `@` filters.

**Archive and sleeping tabs.**
- Tabs you haven't looked at in 12 hours move to the archive. You can change the time or turn it off.
- ⌘⇧T reopens closed tabs, even after a restart.
- After a restart, or if Chord or your computer crashes, open tabs come back with their back and forward history, scrolled where you left them.
- Background tabs sleep after an hour and wake where you left them.

**Split view, Peek and the mini window.**
- Split view puts two to four tabs side by side, kept together as one entry in the sidebar.
- Links from pinned tabs open in a Peek over the page, so the pinned page stays where it was.
- Links from other apps open in a small window you can move into a chord, and link routes send a site's links to the chord you choose (Settings → General).

**Duet.** Press ⌘E / Ctrl+E, or click Duet, for a chat beside the page.
- It uses your own Claude Code or Codex app and subscription. Chord never sees your sign-in; *Sign in* opens a terminal where the app signs you in.
- Ask about the page you're on (it's attached for you), or `@` another tab. Duet asks before it reads anything else, unless you let it read your chord or all your tabs.
- Answers cite their sources with numbered pills; click one to jump to the quote.
- It reads what's on the page, never what you type into forms, and never private windows or sites you add to *Never read* in Settings → Duet.
- Chats stay with each chord, survive a restart, and turn up under `@duet` in the command bar. Export one as Markdown, delete one (the app's own copy goes too), or have Chord keep them for 30 or 90 days.
- Duet only chats and reads; it doesn't move or close your tabs. Turn it off for one chord, or everywhere.
- It reads PDFs open in a tab too, and its citations say which page (*1 · p. 3*). Up to 25 MB and the first 200 pages.
- On Windows, Claude Code or Codex installed only inside WSL works too: Setup offers *Claude Code in WSL (Ubuntu)*.
- A small pie beside the chat's title shows how much of the model's context the chat has used, when your app reports it.

**Safe Browsing.** A warning before suspected phishing and malware sites and downloads, from Google's lists, checked on your computer; only a match sends Google a short partial fingerprint of the address. You're asked before it's turned on, and the notice says what Google sees. Release builds only; off in Google-free mode.

**Google-free mode.** Settings → Privacy: Chord stops contacting Google on its own (no search suggestions, no Safe Browsing lists). Sites you visit can still load from Google, and signing in to Google still works.

**The essentials.**
- Chrome extensions from the Web Store, with buttons in the sidebar or the title bar.
- Videos pop out into picture-in-picture when you switch away.
- Find in page, downloads, permission prompts, and friendly error pages.
- A sign-in box for sites and proxies that ask for a username and password (routers, staging servers). Chord keeps nothing; a sign-in that worked lasts until you quit.
- Several windows, and private windows.
- Editable keyboard shortcuts.
- Interface size: Chord's own sidebar, bars and Settings at 90–150%, with pages at their own zoom.
- Chord can be your default browser.
- A first run that gets you to your first chord in under a minute.
- Update notices.

**Linux.** `.deb` and `.rpm` packages for x64 and arm64, and an AppImage that refuses to run without its sandbox: `sudo apt install ./Chord-<version>-linux-<arch>.deb` or `sudo dnf install ./Chord-<version>-linux-<arch>.rpm`. apt and dnf repositories, and Flathub, are coming.

**Licenses.** Chord's source is MIT, with one MPL-2.0 file. Release builds include a GPL-3.0 extensions library, so they're distributed under the GPL-3.0. Duet's PDF reading uses pdf.js, under the Apache License 2.0; its text ships with every build.
