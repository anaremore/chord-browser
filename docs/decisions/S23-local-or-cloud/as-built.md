# S23: as built

## Slice 1a, first pull request (2026-12-03, [#785](https://github.com/anaremore/chord-browser/issues/785)): the record, the table and the two ways out

Nothing new shows, and #711's stopgap is still on: a chat that was with a model here never goes on with a cloud app.

| Where | What |
| --- | --- |
| `packages/core/src/assistant-record.ts` | The marks (`by`, `from`, `sent`), what *unknown* means in each use, which earlier items go (`everyTurn`, `forCloud`), and whether a tool's result may (`resultMayGo`) |
| `packages/data/src/migrations.ts`, 29 | `assistant_thread.left_here`, and `assistant_app`: a row for each chat and app |
| `apps/desktop/src/main/assistant/to-cloud.ts` | `toCloud()`, `requestForCloud()` (Effects) and `resultForCloud()`. `CloudMessage` and `CloudResult` can be made in this file only, and a cloud session's `send` and `onTool` take nothing else |
| `apps/desktop/src/main/assistant/service.ts` | `giveCloud` and `giveLocal` write the marks, then give the message. `tell` does it for a tool's result |
| `apps/desktop/src/main/control/` | `ToolOutput.from`, on every result |

**Decided while building, where the plan left it open or it had to be otherwise:**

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
- **If the marks can't be saved, nothing goes,** and the chat says *Chord couldn't save this chat, so nothing was sent. Try again.* A tool's result isn't given either.
- **Dictation with a cloud engine** sets nothing yet: that half lands with whichever of the two comes second.

**The simulation** (`apps/desktop/test/unit/assistant-record.sim.test.ts`) drives the real service with faked apps and a faked store, beside a plain model of what each app was really given. It asks, answers, reads, queues, retries, edits, stops, switches, drops sessions, loses them, fails saves, relaunches, imports, starts from a file's chat, and adds turns an older Chord wrote. `RECORD_SEEDS=1-3600 RECORD_STEPS=80` runs a long one.
