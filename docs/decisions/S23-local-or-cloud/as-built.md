# S23: as built

## Slice 1a, first pull request (2026-12-03, [#785](https://github.com/anaremore/chord-browser/issues/785)): the record, the table and the two ways out

Nothing new shows, and #711's stopgap is still on: a chat that was with a model here never goes on with a cloud app.

| Where | What |
| --- | --- |
| `packages/core/src/assistant-record.ts` | The marks (`by`, `from`, `sent`), what *unknown* means in each use, which earlier items go (`everyTurn`, `forCloud`), and whether a tool's result may (`resultMayGo`) |
| `packages/data/src/migrations.ts`, 29 | `assistant_thread.left_here`, and `assistant_app`: a row for each chat and app |
| `apps/desktop/src/main/assistant/to-cloud.ts` | `toCloud()`, `requestForCloud()` (Effects) and `resultForCloud()`. `CloudMessage` and `CloudResult` can be made in this file only, and a cloud session's `send` and `onTool` take nothing else: each keeps what it has in private fields, so a plain object or a spread copy doesn't compile, and what gets round the types (a cast, `Object.assign`) throws where a session reads it (`CloudMessage.read`, `CloudResult.read`) |
| `apps/desktop/src/main/assistant/service.ts` | `giveCloud` and `giveLocal` write the marks, then give the message, one message of a chat at a time. `tell` does it for a tool's result |
| `apps/desktop/src/main/control/` | `ToolOutput.from`, on every result |

**Decided while building, where the plan left it open or it had to be otherwise:**

- **Sites alone are kept, never an address** (`from`, `held`, `told`, and `draftFrom` in `panel.json`), as *Never read*'s rule names them (`neverSiteKey`). Everything that asks, asks of a site: whether it's kept (3b), whether the app is held from it (1a's second half, 1b), and the line under an answer (1c). A full address would be copied onto every later answer and into the app's row. It can say what somebody looked for, and a page can make up new ones without end. Nothing needs a page told apart: an address is no better than a site for that, with the same page behind `?x=1`, `www.` or `http:`, and different mails behind one address. What it costs is in 1c: a page ticked on the card frees its site, so the card has to name the site.
- **Held from a site is held from what's under it too,** as an entry of *Never read* covers both. The other way round it isn't: held from `old.news.example`, an app can still be given `news.example`.
- **An undo takes back only what its own call wrote.** A message that didn't go after all (Stop, or its session was let go of, as its marks were saved; or they couldn't be) takes its own entry out of each `sent`, puts `held` and `asked` back only if they're still its own, and saves that. `told` and, on the disk, `left` stay: they may be too much, never too little. A chat's messages are given one after another, so the next one goes by what's left.
- **With a turn that has no marks, nothing is known of what any of the chat's apps was told.** An older Chord goes on with the same session, under the same id for Codex, and writes nothing here. The narrower rule, the current app's row and only turns after its `asked`, would do for every way I know of. The wider one is one sentence, and what it costs is small: in a chat from before this, or from a file, an app that joined late and had seen only a part of it is unknown as well.
- **A session an older Chord began, or one from before this, has the chat up to its last turn with no marks** (`asked`): what comes later is considered for it. Turns an older Chord wrote go to every other session that has seen the chat, once, since they don't say who was told. At the most an app gets them twice.
- **A refusal that quotes the page is unknown.** Only one does: *Something is covering that element: …*, whose name can be a frame's. A test goes through every refusal that's made with something in it, and fails on a new one that nobody has looked at.
- **A PDF whose download didn't say where it ended up is unknown.**
- **`told` is everything an app has been told in the chat,** not only since its last answer, as the plan had it. It's in the app's row and never shrinks. So a session that starts again, or a reply that ended with no words, needs no working out, and there's one list to get right.
- **A missing mark is what's saved for *unknown*.** A record from an older Chord, from a file, or one that can't be read is then unknown by itself. `left` is `false` or absent for the same reason, and in the database only 0 says that nothing has left. Once it's anything else it stays, whoever writes 0 later.
- **An older Chord leaves `left_here` as it was,** and writes turns with no marks. So as a chat is read, `left` counts only while each of its items says it went to nobody (`stayedHere`).
- **An entry in `sent` says whether it was the request.** The second pull request gives an app back only the tabs of its own requests, and what an app is held from leaves out its own answers.
- **`held` is worked out and saved from the start, and nothing is held yet:** between two cloud apps every page counts as ticked, as today, and a chat with anything local doesn't get there. The second pull request enforces it.
- **Between Claude Code and Codex, what goes is what went:** to a session that hasn't seen the chat, its newest turns; to one that has, what another cloud app was told since. What's new is that each keeps its own session at a switch, so going back goes on with it instead of starting again from a summary. *Delete*, *Keep chats for…*, *Clear all chats* and an import's Undo give back every session.
- **A local model picked in a cloud chat still deletes the cloud apps' copies.** With the stopgap on, nothing could ever go on with them. Slice 1b changes that.
- **An attached tab's address is behind the answer also when nothing was read of it:** its site is in the message.
- **What an action says, an outline, a picture and *page diagnostics* have no list yet, so they're unknown,** and so is every later answer of that session. A refusal lists the tab it's about, and the tab it names. Both wait for slice 3, where the frames are listed.
- **A picture put in the message box is unknown too,** since it can show a frame of any site.
- **The words and pictures Chord puts in the box keep their marks** until the box is empty or they're sent: *Edit and send again*, and ↑ in an empty box, which brings back the last question without its pictures. **The box has what's behind its words, and sends both** (`box-words.ts`, `AssistantBehind`): another window may have the same chat's box with other words in it. A message that's named and isn't there, or a box that doesn't say, is unknown. Undo after the box was emptied brings back what was behind it. They go with the draft when its chat is deleted, cleared or past its date. A suggestion's button sends Chord's own words, so it leaves the box and its marks alone.
- **If the marks can't be saved, nothing goes,** and the chat says *Chord couldn't save this chat, so nothing was sent. Try again.* A tool's result isn't given either.
- **A question that couldn't be sent isn't sent later by itself.** An app that goes on with its session doesn't get it with the next message, as before.
- **A chat whose last save failed** is kept as it is in memory, and that's the chat: read again, it goes on from there (but what isn't known on the disk isn't: an import may have put turns in it); a site that's only in memory is saved before the app is told of it again; it's saved once more as Chord quits; and it's deleted with the ids the disk doesn't have.
- **A tool's result that's held back from a cloud app isn't written down as told,** since it wasn't. If a site is held only while that's being saved, the record names one too many.
- **Dictation with a cloud engine** sets nothing yet: that half lands with whichever of the two comes second.

**Limits, known and left:**

- **After a downgrade, a copy can be forgotten.** An older Chord knows one session for each chat, and writes a new one's id over it. The one before is then nobody's, and stays with its app.
- **Going back to an app after a long time elsewhere** brings the newest 6,000 characters of what it hasn't seen, and what's before that is never offered again.
- **If Chord is killed between the save and the send,** the chat says that an app was given something it never got.
- **A question that a model on another computer answered** (#711 stops it and says so) marks that question as gone, and the chat as left. The session had been given the chat before it too, and those turns aren't marked: a model that's listed as local was asked, and no line under them says that nothing was sent, since `left` is set.
- **A Delete or a Clear all chats that fails** leaves the chats as they're on the disk, and says so: over the new chat, or in Settings. A message that was on its way then doesn't go, and one whose picture was still being written isn't in the chat. With *Clear all chats*, the record can afterwards name a site that the app wasn't told of, and never lacks one.
- **With a full disk, what's known of an unsaved chat stays in memory** until Chord quits: a few hundred bytes each.
- **An older Chord that writes `panel.json`** keeps the text in a message box and drops what's behind it, so it counts as your own words.
- **`www.com` is recorded as `com`, and `www.co.uk` as `co.uk`,** by *Never read*'s own rule for `www.`. It only holds back too much.
- **If saving still fails as Chord quits,** the id of a session that began meanwhile is lost, and its copy stays.

**The simulation** (`apps/desktop/test/unit/assistant-record.sim.test.ts`) drives the real service and the real database with faked apps, beside a plain model of what each app was really given. It asks, answers, reads, queues, retries, edits, stops (also as a message is on its way), switches, drops sessions, loses them, fails saves anywhere, deletes a chat or clears them all (three times in four that fails), also as a picture is still being written, relaunches, imports, and starts from a file's chat. An older Chord goes on with the chat by writing its own rows, with the same session or another. After every step, no cloud app has anything that was made here, or that the chat doesn't say it was given; every app has the rest of the chat by the time it's asked something; no list lacks a site; and no chat that was deleted is there again. At the end, deleting the chats gives back every copy. `RECORD_SEEDS=1-3600 RECORD_STEPS=80` runs a long one, and `RECORD_TRACE=1` prints the chat of a seed that fails.
