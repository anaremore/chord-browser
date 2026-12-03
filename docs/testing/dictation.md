# Dictation: checking by hand

About **fifteen minutes on each computer**, once the speech model is there. Windows 11 and macOS, before the release that turns dictation on.

Unit tests and the E2E (a sound file as the microphone, in Linux, Windows and macOS runners) cover the box, the session, the engine and the model. What's left needs a person: the system's own question about the microphone in a packaged app, a real microphone, a screen reader, and real keyboards (DESIGN.md §7.19; `docs/decisions/S21-dictation/plan.md`).

## Setting up

- A **packaged** build with dictation on, with a profile of its own (`--user-data-dir=<a temp folder>`, ARCHITECTURE.md §7, *Throwaway profiles*). On macOS use one that has never asked for the microphone.
- A speech model in it: *Download* on the first-use card (#803). Before that's built, copy one into the profile's `speech-models` folder.
- The assistant set up with any of its apps, so that its panel has a message box. Nothing needs to be sent.
- Delete the profile folder afterwards. On macOS, remove Chord from System Settings → Privacy & Security → Microphone.

Note each row as *as expected*, or what happened, with the system's version.

## The microphone's permission (4 minutes)

| Do | Expected |
|---|---|
| **macOS:** press the microphone for the first time | The system asks, with Chord's words, which name dictating: *…So can you, to dictate messages.* The box says *Opening the microphone…* |
| **macOS:** *Don't Allow* | *Chord can’t use your microphone. macOS is set not to let it.* and **Open Settings**, which opens Privacy & Security → Microphone |
| **macOS:** allow it there, come back, and start again | It listens. Nothing asks twice |
| **macOS,** with a fresh profile and permission reset: hold ⌃⇧D, let go to click *Allow* | It goes on listening, as after a tap. If you take more than a second to come back, nothing is written down |
| **Windows:** Settings → Privacy & security → Microphone: turn *Let desktop apps access your microphone* off, then press the microphone | *Chord can’t use your microphone. Windows is set not to let it.* and **Open Settings**, which opens that page |
| **Windows:** turn it on again, **Try again** | It listens |
| Both: while it listens, look for the system's sign that the microphone is in use | The orange dot (macOS), the taskbar's microphone (Windows). It goes as soon as you're done |

## A real microphone (3 minutes)

| Do | Expected |
|---|---|
| Say two sentences with a name and a number, as you'd ask something | They're in the box. How many words would you fix? |
| The same quietly, from where you'd sit back | The words are in the box, or offered with *Put it in*. Nothing is lost without a word |
| Say nothing for ten seconds, then ✓ | *Nothing heard. Is the right microphone on?*, or words offered; nothing in the box |
| Mute the microphone while you talk (a headset's button, or the system's), and once, unplug it | It stops at once and writes down what it heard |
| Dictate while a video plays on the speakers | What gets in that you didn't say? |

## A screen reader (5 minutes)

VoiceOver (⌘F5) on macOS, Narrator (Ctrl+Win+Enter) on Windows.

| Do | Expected |
|---|---|
| Reach the button by the screen reader and activate it | It's *Dictate*, a button. It starts listening, **or** the line says *That didn’t start it. Hold … in the message box instead.* and that's read out. Note which |
| In the message box, hold the shortcut, say a sentence, let go | You hear *Listening*, *Writing it down*, *Done*; the keys reach Chord with the screen reader on; the screen reader doesn't talk into the dictation badly enough to be written down |
| Tap the shortcut, move to the buttons | *Cancel dictation* and *Done dictating* |
| Turn the microphone off in the system and start | The problem's line is read at once, and its button can be reached |

## Other keyboards (3 minutes)

The shortcut goes by where the D key is on a US keyboard, whatever is printed there.

| Do | Expected |
|---|---|
| **Windows,** with two keyboard layouts installed (Ctrl+Shift switches between them there): hold Ctrl+Shift+D and talk | It starts and ends with the keys. The layout is what it was before, and no letter is typed |
| The same on a layout where D is elsewhere (Dvorak, say) | The key in D's US place starts it. Note that the tooltip still says Ctrl+Shift+D |
| **macOS,** with a second input source (French or Dvorak): hold ⌃⇧D | The same; letting go ends it |
| A tap, then a tap | The first leaves it listening, the second ends it |
| While it listens: Enter; again; Esc; and with the keys still held on Windows, **not** Esc (Ctrl+Shift+Esc opens Task Manager) | Enter ends it and sends only on a second press once the words are in. Esc takes out the words that came |
