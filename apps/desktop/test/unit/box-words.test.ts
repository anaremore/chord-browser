import { describe, expect, it } from 'vitest';
import { BoxWords } from '../../src/renderer/shell/box-words';

// S23: what's behind the words in the message box goes with them (Neon's B2 on #804).
describe('what’s behind the words in the box', () => {
  it('the person’s own, until Chord puts others there; a draft has what it was kept with', () => {
    const words = new BoxWords(['a.example']);
    expect(words.behind).toEqual({ from: ['a.example'], reused: [] });
    words.reuse('m1');
    words.reuse('m2');
    words.reuse('m1');
    expect(words.behind).toEqual({ from: ['a.example'], reused: ['m1', 'm2'] });
    words.has('edited');
    expect(words.behind).toEqual({ from: ['a.example'], reused: ['m1', 'm2'] });
    words.shows(null);
    expect(words.behind).toEqual({ from: null, reused: [] });
    words.shows([]);
    expect(words.behind).toEqual({ from: [], reused: [] });
  });

  it('emptied, what’s written next is the person’s own; what Undo brings back isn’t, till it’s sent or another chat’s', () => {
    const words = new BoxWords([]);
    words.reuse('m1');
    words.has('  ');
    expect(words.behind).toEqual({ from: [], reused: [] });
    words.has('mine');
    expect(words.behind).toEqual({ from: [], reused: [] });
    words.has('What was this?', true);
    expect(words.behind).toEqual({ from: [], reused: ['m1'] });
    words.shows([]);
    words.has('mine', true);
    expect(words.behind).toEqual({ from: [], reused: [] });
  });

  it('what it said once stays as it was then: a save that comes late has its own', () => {
    const words = new BoxWords([]);
    words.has('');
    const late = words.behind;
    words.reuse('m1');
    expect(late).toEqual({ from: [], reused: [] });
  });

  it('more messages than can be named: not known', () => {
    const words = new BoxWords([]);
    for (let i = 0; i < 51; i++) words.reuse(`m${i}`);
    expect(words.behind).toEqual({ from: null, reused: [] });
  });
});
