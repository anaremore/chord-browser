# S20: Threat checklist

Before the design review. Each row is something to show in a test, not only to believe. See [plan.md](plan.md).

## The microphone

| # | What could go wrong | What stops it | The row |
|---|---|---|---|
| M1 | A site gets the microphone through dictation's exception | Another session and handler; the exception checks the asker, its main frame and Chord's own address | A page asks while you dictate: its own prompt, and no before you answer |
| M2 | An agent or the assistant starts dictation | `dictation:start` takes the shell role only; agents' input goes to their tabs; no tool for it | The call from every other role is refused |
| M3 | Chord's UI asks for more (the camera, the screen) | Audio alone, exactly | `['audio','video']`, `['video']` and `display-capture`: refused |
| M4 | It stays on after you're done | Every end stops the tracks; main ends it at two minutes whatever the renderer does | Panel closed, window closed, renderer gone, locked, asleep |
| M5 | It listens with no sign | The sign shows before the first sample is taken; the system's own light stays | The sign is in the same frame as the start |
| M6 | An old yes is used later | One use, a few seconds | A second request with no new start: refused |
| M7 | A private window | Main refuses it, whatever the renderer shows | Refused |

## The audio and the words

| # | What could go wrong | What stops it | The row |
|---|---|---|---|
| A1 | Audio or words on disk | Memory only; nothing in logs, settings or crash notes | The profile folder is the same before and after, but for the draft you can see |
| A2 | Words sent before you read them | They only go in the box; Enter while listening is Done | Enter at every moment of it |
| A3 | Words from a server act on Chord | Plain text in a text field; capped; control characters dropped | Markup, 10 MB, bidi marks |
| A4 | Words land in another chat | Tied to the chat and box it started in | Switch chats while it works: nothing lands in the new one |
| A5 | Another window's dictation | One at a time in the whole app | Start in two windows |

**Stated limit:** the system can swap memory to disk, and Chord can't stop that.

## The key

| # | What could go wrong | What stops it | The row |
|---|---|---|---|
| K1 | It reaches a renderer | One way in, no way back; views say only that there is one | No view or reply holds it |
| K2 | It reaches sync, an export, a backup or a log | It isn't a setting; kept by the system's key store | Search all four for a marker key |
| K3 | It's sent to another address | Tied to the address it was saved for; redirects refused; https only | Change the address; a 302 and a 307 to another host |
| K4 | Linux without a keyring | Until you quit, and said | `basic_text`: nothing written |

## The network

| # | What could go wrong | What stops it | The row |
|---|---|---|---|
| N1 | Your voice in the clear across the internet | http only to loopback, private and link-local addresses | Each kind of address, IPv4 in IPv6 too |
| N2 | A name that changes between the check and the request | Looked up once; that address is used | A name that answers differently the second time |
| N3 | The request carries your sign-ins | Its own session, no cookies | A server that looks for them |
| N4 | A server that never answers, or never stops | 30 s; 64 KB | Both |
| N5 | A web page sets the address | Settings' role only | Refused from every other role |

## The model and the native code

| # | What could go wrong | What stops it | The row |
|---|---|---|---|
| E1 | A changed model file | Pinned SHA-256, checked before it's first loaded and after each download | One byte changed: deleted, never loaded |
| E2 | Native code goes wrong | A process of its own, with no key, no network use and no database; its end isn't the app's | Kill it mid-piece: redone once, then said |
| E3 | It takes the computer's memory | Pieces of 20 s at most; ends after a minute idle | Longest first, 300 pieces: memory levels off |
| E4 | The native package changes under us | Pinned version, lockfile hash, one version step at a time | The lockfile |

## Open, for the review

- Is a Tailscale address (100.64.0.0/10) local? It's encrypted by Tailscale, but the same range is also used by phone
  carriers. The plan says no for now: use https there.
- Should your own server take a key too? Some people's do. Not in the first slices.
