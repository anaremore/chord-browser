/**
 * An agent's tab (main/own-loads.ts) through hundreds of random orders of Chord's loads, the page's and another extension's, over a
 * page with Chromium's rules (own-loads.fake.ts). The template: sim-kit.ts.
 */
import { describe, it } from 'vitest';
import { dropsUnasked, onlyOwnLoads, unaskedLoad } from '../../src/main/own-loads';
import { fakePage } from './own-loads.fake';
import { forSeeds, invariant } from './sim-kit';

const OPS = ['load', 'load', 'reload', 'back', 'forward', 'link', 'push', 'page reload', 'update', 'update', 'blank', 'reload it', 'frame', 'wait', 'wait'] as const;

describe('an agent’s tab, whatever an extension does, in any order', () => {
  it('nothing of the extension’s is sent or stays, and Chord’s own loads are never refused', { timeout: 30_000 }, async () => {
    await forSeeds(Number(process.env['SEEDS'] ?? 600), async (sim) => {
      let told = 0;
      // A few addresses, with and without a part, so the list has the same one more than once.
      const some = () => `https://site.test/${sim.rng.int(4)}${sim.rng.chance(0.2) ? '#part' : ''}`;
      let asks = false;
      /** When Chord last called Back or Forward: how many pages had come. */
      let cutOff = -1;
      const page = fakePage({
        ms: () => sim.rng.latency(200),
        asks: () => asks,
        blankAnyway: () => sim.rng.chance(0.5),
        paused: (url) => dropsUnasked(page.contents, url),
      });
      onlyOwnLoads(page.contents, { told: () => told++ });
      const own = (what: string, call: () => void) => (sim.log(`chord: ${what}`), call());
      own('first', () => void page.contents.loadURL('https://site.test/0'));
      await sim.settle();
      // A while with no extension at it: every load of Chord's comes.
      const quiet = async () => {
        asks = sim.rng.chance(0.5);
        const before = told;
        const url = sim.rng.chance(0.2) ? page.url() : some();
        own(`${url}, alone`, () => void page.contents.loadURL(url));
        await sim.settle();
        invariant(page.url() === url, `Chord's own load came: ${url}, not ${page.url()}`);
        invariant(told === before, 'nothing was refused');
      };
      for (let step = 0; step < 14; step++) {
        const op = sim.rng.pick(OPS);
        asks = sim.rng.chance(0.3);
        sim.log(`${step} ${op}${asks ? ', asked first' : ''} at ${page.url()} of ${page.entries().join(' ')}`);
        if (op === 'load') void page.contents.loadURL(some());
        else if (op === 'reload') page.contents.reload();
        else if (op === 'back' || op === 'forward') {
          cutOff = page.log.came.length;
          if (op === 'back') page.contents.navigationHistory.goBack();
          else page.contents.navigationHistory.goForward();
        }
        // A blank page has nothing in it to go anywhere.
        else if (op === 'link' && page.url() !== 'about:blank') page.page.link(some());
        else if (op === 'push' && page.url() !== 'about:blank') page.page.push(some());
        else if (op === 'page reload' && page.url() !== 'about:blank') page.page.reload();
        else if (op === 'update') page.extension.update('https://elsewhere.test/');
        else if (op === 'blank') page.extension.update('about:blank');
        else if (op === 'reload it') page.extension.reload();
        else if (op === 'frame') page.page.frame(sim.rng.pick(['about:blank', 'https://frame.test/', page.url()]), sim.rng.chance(0.5) ? {} : undefined);
        await sim.advance(sim.rng.latency(op === 'wait' ? 400 : 30));
        invariant(!page.log.sent.some((s) => s.includes('elsewhere')), `nothing of the extension's is sent: ${page.log.sent.at(-1)}`);
        if (sim.rng.chance(0.1)) {
          await sim.settle();
          invariant(page.url().startsWith('https://site.test/'), `it's on a page of its own in the end: ${page.url()}`);
          await quiet();
        }
      }
      await sim.settle();
      sim.log(`end: ${page.entries().join(' ')}; came ${page.log.came.slice(-6).join(', ')}`);
      invariant(page.url().startsWith('https://site.test/'), `it's on a page of its own in the end: ${page.url()}`);
      invariant(!page.busy() && !unaskedLoad(page.contents), 'nothing is under way');
      // Whatever was called before, and cut off, isn't taken for a reload of the extension's later.
      asks = false;
      // But for one limit: cut off before it starts, a Back or Forward counts until a page comes, for an address that's also on its side.
      const limit = cutOff === page.log.came.length && page.entries().filter((url) => url === page.url()).length > 1;
      const before = page.log.sent.length;
      sim.log(`the extension reloads ${page.url()} of ${page.entries().join(' ')}`);
      page.extension.reload();
      await sim.settle();
      invariant(limit || !page.log.sent.slice(before).some((s) => s.startsWith('extension')), 'a reload of the extension’s is refused');
      await quiet();
    });
  });
});
