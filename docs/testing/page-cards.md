# By hand: the cards a page brings, with a screen reader

What a page asks (`alert`, `confirm`, `prompt`, #240) and *Leave this page?* (#144) are Chord's own cards over the page (DESIGN.md §7.18). This is what each gives a screen reader, read from Chromium's accessibility tree on 2026-12-03 (Linux, Electron 45.6.0). **What a screen reader makes of it is what this check is for:** nobody has tried one yet.

Take VoiceOver on macOS (⌘F5), Narrator or NVDA on Windows, or Orca on Linux. Keep the page's tab on screen and click in the page first, so the keyboard is there.

## What to hear

In this order: the kind of box, its name, its description, then what has the keyboard. Once, and to the end: the keyboard doesn't move while it's read.

| Card | Name | Description | Has the keyboard | Then with Tab, in a ring |
| --- | --- | --- | --- | --- |
| `alert` | *example.com says* | the page's message | **OK** | nothing else |
| `confirm` | *example.com asks* | the page's message | **OK** | Cancel |
| `prompt` | *example.com asks* | the page's message | the field, named by the message, with the page's suggestion selected | Cancel, OK |
| A page's second question | as its kind | as its kind | as its kind | *Don't let this page show more until it reloads*, a checkbox, not ticked, before the buttons |
| A message too long for the card | as its kind | the whole message, to its end | as its kind | *Message*, a group the arrow keys scroll, before the buttons |
| *Leave*, one page | *Leave this page?* | *What you changed on example.com may not be saved.* | **Stay** | Leave |
| *Leave*, several | *Leave 3 pages?* | *What you changed on a.example, b.example and 1 more may not be saved.* | **Stay** | Leave |
| *Leave*, a page with no site (a file) | *Leave this page?* | *What you changed here may not be saved.* | **Stay** | Leave |

Who asks, when it isn't a site's page: *Part of this page asks* (a sandboxed frame), *This page asks* (a file), *The extension Notes asks*.

Each box is an `alertdialog`, and modal: the page behind can't be reached. **OK** and **Leave** are dimmed for the first half second (`aria-disabled`), and are there to be read all the same.

## Steps

1. Open a page, click in it, and run each of these in its console, one after the other:
   - `alert('Your draft was saved.')`
   - `confirm('Delete this note?')`
   - `prompt('Name this note:', 'Untitled')`
   - `confirm('Terms. '.repeat(400) + 'Agree?')`
2. For each: listen to the end. Tab once round. Enter for the first two; Esc for the others.
   - The answer comes back in the console, and the keyboard is in the page again, where it was.
3. **Leave:** on a page with a text box, run `addEventListener('beforeunload', (e) => e.preventDefault())`, and type in the box. Reload.
   - Enter is *Stay*: what you typed is there. Reload again, Tab to *Leave*, and press Space.
4. **While you type elsewhere:** run `setTimeout(() => confirm('Still there?'), 4000)`, then open the command bar (⌘T or Ctrl+T) and type.
   - The keyboard stays in the command bar. *example.com asks* is read once, politely, after what you're typing. (Not in the tree above: a debugger's page always says it has the focus. Read from the code.)
5. **A tab behind:** run the same, and go to another tab. The first tab's row is read with *waiting for your answer*. Go back: the card is there, and has the keyboard.

Write down what was cut off, read twice, or missing, with the screen reader's name and version.
