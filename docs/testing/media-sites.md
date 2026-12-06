# Media sites: checking the Now playing card by hand

The Now playing card (DESIGN.md §7.10) reads, plays and pauses most pages through their `<video>` and `<audio>` elements, and most players follow their element. A few keep their own state or play from outside the page, so the card presses the site's own button instead (`apps/desktop/src/main/media-sites.ts`). Their markup changes without notice, and E2E can't reach the real sites, so check them by hand before a release and whenever one is reported broken.

E2E covers the mechanism with a stand-in page that behaves like a live-stream player (`apps/desktop/test/e2e/media.spec.ts`, *on a live-stream site, Play and Pause press its own button*).

## For each site

1. Open the site in a chord and start something playing in its tab.
2. Switch to another tab: the card appears with the tab's title (and the track, when the site sets Media Session).
3. **Pause** on the card: the site's player shows paused, and the sound stops.
4. **Play** on the card: it plays again, and the site's own button agrees.
5. Switch to another chord and repeat 3 and 4.
6. Go back to the tab, pause it there, switch away: no card.

## Site kinds

Sites are listed by kind here; the hooks each one needs are in `media-sites.ts`.

| Kind | Try | What the card presses | Notes |
|---|---|---|---|
| Live-stream player | A live channel | Its play/pause button (`data-*` hook); state from a `data-*` player-state attribute | Playing its `<video>` directly is undone by its player |
| Video site | A video, then a short | Its `<video>` | Its player follows the element. A short after a video leaves the video's player in the page, paused: the card must pause the short |
| Music-video site | A playlist | Its `<video>` | The player bar follows the element |
| Audio-track site | A track | Its play button; state from its `playing` class | It plays from an element outside the page, so only its button reaches it (and says whether it plays) |
| Album-page player | An album page | Its inline play button; state from its `playing` class | |
| Anything else | A video or podcast page | The page's own `<video>` / `<audio>` | |

Sites that need DRM (streaming services) don't play in Chord yet (ARCHITECTURE.md §16, D4).

When a site's button changes, update its entry in `media-sites.ts` (prefer `data-*` hooks and ids over generated class names) and this table. Add a site only when its element doesn't work: a site's button is one more thing that breaks when it changes its markup.
