# Dictation: checking by hand

**Fifteen minutes on one computer,** once it's set up: Windows 11 and macOS, before the release that turns dictation on.

Tests already cover the box, the keys, what ends a dictation, the engine and the model. What's left needs a person: the system's own microphone permission in a packaged app, a real microphone, a screen reader and real keyboards. Do them in this order, and note each row as *as expected* or what happened, with the system's version.

## Before the clock

- A **packaged** build with dictation on, started with `--user-data-dir=<a temp folder>`, with the speech model downloaded in it and the assistant set up with any of its apps. Nothing needs to be sent.
- **macOS:** `tccutil reset Microphone com.chordbrowser.Chord`, so that it asks. Your everyday Chord will ask again too.
- Add a second keyboard layout or input source where D is somewhere else (French or Dvorak).
- A headset or a microphone you can mute.

Afterwards, delete the temp folder and the layout.

## 1. The permission (4 minutes)

| System | Do | Expected |
|---|---|---|
| macOS | With the keyboard in the message box, hold ⌃⇧D. Let go, and click *Allow* | The system's question names dictating (*…So can you, to dictate messages.*). It goes on listening, as after a tap, with the orange dot. Tap ⌃⇧D: it ends, and the dot goes |
| macOS | System Settings → Privacy & Security → Microphone: turn Chord off. Press the microphone beside Send | *Chord can’t use your microphone. macOS is set not to let it.* **Open Settings** opens that page. Turn it on again: **Try again** listens |
| Windows | Press the microphone | It listens, with no question, and the taskbar shows the microphone in use. ✓: both go |
| Windows | Settings → Privacy & security → Microphone: turn *Let desktop apps access your microphone* off. Press it again | *Chord can’t use your microphone. Windows is set not to let it.* **Open Settings** opens that page. Turn it on again: **Try again** listens |

## 2. A real microphone (3 minutes)

| Do | Expected |
|---|---|
| Ask something in two sentences, with a name and a number | It's in the box. How many words would you fix? |
| The same quietly, sitting back | It's in the box, or offered with *Put it in*. Nothing is lost without a word |
| Say nothing for ten seconds, then ✓ | Nothing goes in the box, and the line under it names the microphone you used |
| Mute the microphone while you talk | It stops, and writes down what it had heard |

## 3. A screen reader (5 minutes)

VoiceOver (⌘F5) on macOS, Narrator (Ctrl+Win+Enter) on Windows.

| Do | Expected |
|---|---|
| Go to the button with the screen reader and activate it | It's read as *Dictate*, a button. It starts listening, **or** you hear *That didn’t start it. Hold … in the message box instead.* Note which |
| Back in the message box, hold the shortcut, say a sentence, let go | The keys reach Chord. You hear *Listening*, *Writing it down* and *Done*, and the screen reader's own voice isn't written down |
| Tap the shortcut, then move to the two buttons and use the second | *Cancel dictation* and *Done dictating* |

## 4. Another keyboard (3 minutes)

Switch to the second layout. The shortcut goes by where D is on a US keyboard, whatever is printed there.

| Do | Expected |
|---|---|
| Hold Ctrl+Shift+D (⌃⇧D) with the key in D's US place, talk, let go | It listens while you hold, and ends as you let go. No letter is typed. (The tooltip still says D) |
| **Windows,** where Ctrl+Shift itself switches layouts: do it again | The layout is what it was before |
| **Windows:** while you still hold Ctrl+Shift, don't press Esc to cancel | It opens Task Manager: let go first, or click ✕. Say if that surprised you |
