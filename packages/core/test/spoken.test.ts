/**
 * What a dictation says, as it's written (#811). Two tables: what changes, and (longer) what must stay as it was said, to the
 * letter. A wrong change in somebody's message is worse than a price in words, so a new rule starts with its rows in the second.
 */
import { describe, expect, it } from 'vitest';
import { heardWord, tidySpoken as tidyWhole } from '../src/spoken';

/** Its words alone. The last period has rows of its own, below. */
const tidySpoken = (text: string) => tidyWhole(text).text;

/** [as it was said, as it's written] */
const CHANGES: Record<string, [string, string][]> = {
  'the owner’s own try': [['Maybe Amazon dot com or Google dot com um or five dollars and ninety five cents', 'Maybe amazon.com or google.com or $5.95']],
  hesitations: [
    ['I was um thinking about it', 'I was thinking about it'],
    ['I was, um, thinking about it', 'I was, thinking about it'],
    ['Um, I think we should go.', 'I think we should go.'],
    ['Um, so what do you think?', 'So what do you think?'],
    ['Uh, um, maybe it is the other one.', 'Maybe it is the other one.'],
    ['It was uh... the blue one', 'It was the blue one'],
    ['Okay. Um. Let’s go to the shop.', 'Okay. Let’s go to the shop.'],
    ['I wanted to, uh. Never mind that.', 'I wanted to. Never mind that.'],
    ['I don’t know what it is um.', 'I don’t know what it is.'],
    ['That is the erm other thing', 'That is the other thing'],
    ['So, er, what is it for?', 'So, what is it for?'],
    ['Ummm the first one, I think', 'The first one, I think'],
    ['We need it and uhm the rest of it', 'We need it and the rest of it'],
    ['What is it?\nUm, I think it is a bird.', 'What is it?\nI think it is a bird.'],
    ['Um, iPhone is what I have', 'iPhone is what I have'],
  ],
  'web addresses': [
    ['amazon dot com', 'amazon.com'],
    ['Amazon dot com is down', 'Amazon.com is down'],
    ['Go to Amazon dot com.', 'Go to amazon.com.'],
    ['example dot co dot uk slash news', 'example.co.uk/news'],
    ['It’s on example dot co dot uk slash news and then look for it', 'It’s on example.co.uk/news and then look for it'],
    ['see www dot example dot org', 'see www.example.org'],
    ['visit docs dot example dot dev slash start slash here', 'visit docs.example.dev/start/here'],
    ['Try example dot ai, or example dot io?', 'Try example.ai, or example.io?'],
    ['I was on (example dot net) all day', 'I was on (example.net) all day'],
    ['it is at example dot gov dot uk now', 'it is at example.gov.uk now'],
    ['amazon dot com slash google dot com', 'amazon.com slash google.com'],
    ['Their shop, example dot shop dot com, is open', 'Their shop, example.shop.com, is open'],
    ['go to example dot co uk', 'go to example.co.uk'],
    // The path's words aren't said to be one or more: the address, and the rest as it was.
    ['go to example dot com slash about us', 'go to example.com slash about us'],
  ],
  prices: [
    ['five dollars and ninety five cents', '$5.95'],
    ['Five dollars and ninety-five cents.', '$5.95.'],
    ['It costs twenty dollars.', 'It costs $20.'],
    ['It was one dollar.', 'It was $1.'],
    ['It’s five dollars and one cent', 'It’s $5.01'],
    ['five dollars and five cents, please', '$5.05, please'],
    ['a hundred dollars', '$100'],
    ['one hundred and fifty dollars an hour', '$150 an hour'],
    ['twelve hundred dollars', '$1,200'],
    ['two thousand three hundred and forty five dollars', '$2,345'],
    ['one hundred twenty thousand dollars a year', '$120,000 a year'],
    ['five million dollars', '$5 million'],
    ['two point five million dollars', '$2.5 million'],
    ['5 dollars and 95 cents', '$5.95'],
    ['$5 and ninety five cents', '$5.95'],
    ['1,200 dollars', '$1,200'],
    ['about thirty euros', 'about €30'],
    ['thirty euros and fifty cents', '€30.50'],
    ['three pounds and fifty pence', '£3.50'],
    ['It’s ten dollars and I have five dollars', 'It’s $10 and I have $5'],
    ['ten dollars and twenty minutes of my time', '$10 and twenty minutes of my time'],
    ['(about) "fifty dollars"', '(about) "$50"'],
    ['I need five um dollars for it', 'I need $5 for it'],
  ],
  percentages: [
    ['twenty percent', '20%'],
    ['twenty per cent of it', '20% of it'],
    ['It’s up twenty-five percent!', 'It’s up 25%!'],
    ['two point five percent', '2.5%'],
    ['one hundred percent', '100%'],
    ['ninety nine point nine percent', '99.9%'],
    ['3.5 percent', '3.5%'],
  ],
};

const STAYS: Record<string, string[]> = {
  'the ones it was asked about': [
    'one of them',
    'the dot com bubble',
    'ten four',
    'a hundred percent sure',
    'point five',
    'dot your i’s and cross your t’s',
    'I have five, dollars are what I need',
  ],
  'words that aren’t hesitations': [
    'Hmm.',
    'Hmm, that is what I think',
    'Mm, yes it is',
    'To err is human',
    'I hum the tune and the album is good',
    'the word um is in the list',
    'people who say um a lot',
    'She said um a lot, and I know it',
    'He got an um out of me, that is all',
    'Is it “um” or “uh” that you say?',
    'It is the University of Michigan, UM',
    'He is in the ER',
    'the er thing is what it is',
    'Uh huh, that is what I think',
    'Uh-huh, that is it',
    'uh oh, that is not what I want',
    'Um?',
    'Um.',
    'Um, uh.',
    'Ah, I see what it is',
    'Oh, that is it',
  ],
  'other languages': [
    'Wir treffen uns um fünf Uhr',
    'Ich bin um die Ecke und er ist nicht da',
    'Er, der Mann, ist nicht da',
    'Eu tenho um carro que não é meu',
    'Han er, tror jeg, ikke her',
    'C’est euh le mien',
  ],
  'dots that aren’t addresses': [
    'the early dot com days were wild',
    'most dot com companies failed',
    'a dot com company',
    'He sold his big dot com and left',
    'during the dot com boom',
    'early dot com days',
    'connect the dots',
    'dot com',
    'the red dot on the map',
    'a dot in the middle',
    'put a dot at the end',
    'use the dot net framework',
    'it is in C sharp dot net',
    'written in asp dot net',
    'go to the new york times dot com',
    'New York Times dot com is where I saw it',
    'look on home depot dot com',
    'it is on stack overflow dot com',
    'seven eleven dot com',
    'polka dot dress',
    'say dot dot dot and wait',
    'amazon dot com dot dot dot',
    'it is at dot five',
    'go to amazon, dot com',
    'and slash or',
    'he or slash she',
    'the dot is red',
    'example dot in the corner',
    'example dot it is',
    'it’s about dot me',
    'amazon dot company',
    'google dot command',
    'my amazon dot com account',
    'the amazon dot com page',
  ],
  'numbers that aren’t amounts': [
    'one of the five people',
    'I have five',
    'twenty twenty five',
    'nineteen ninety five',
    'at five thirty',
    'chapter five',
    'the one percent',
    'a hundred percent',
    'point five percent',
    'ten to twenty percent',
    'ten or twenty percent',
    'ten, twenty percent',
    'the twentieth percentile',
    'what percent is it',
    'a small percentage',
    'fifty fifty',
    'per cent',
    'percent',
  ],
  'money nobody could be sure of': [
    'twenty or thirty dollars',
    'twenty to thirty dollars',
    'between twenty and thirty dollars',
    'a couple hundred dollars',
    'a few hundred dollars',
    'a couple of hundred dollars',
    'several thousand dollars',
    'hundreds of dollars',
    'half a million dollars',
    'I feel like a million dollars',
    'two and a half dollars',
    'five and a half million dollars',
    'two point five dollars and ninety five cents',
    'five dollars ninety five',
    'five dollars and twenty',
    'five dollars and twenty, please',
    'five dollars and a half',
    'five dollars and change',
    'five ninety five',
    'nineteen ninety five dollars',
    'a five dollar bill',
    'the sixty four thousand dollar question',
    'that one dollar',
    'one dollar bills',
    'not one dollar',
    'a dollar',
    'dollars',
    'dollars and cents',
    'my two cents',
    'fifty cents',
    'ninety five cents',
    'five Canadian dollars',
    'five pounds',
    'I lost five pounds and ninety five people saw it',
    'twenty pounds of flour',
    'in dollars and euros',
    'five, ten dollars',
    'twenty twenty five dollars',
  ],
  nothing: ['', ' ', '\n', 'Hello.', 'What is it for?', '  two  spaces  stay \n and lines\n\ntoo ', '— – …', '…'],
};

describe('what changes', () => {
  for (const [what, rows] of Object.entries(CHANGES)) {
    it.each(rows)(`${what}: %s`, (said, writes) => {
      expect(tidySpoken(said)).toBe(writes);
    });
  }
});

describe('what stays as it was said', () => {
  for (const [what, rows] of Object.entries(STAYS)) {
    it.each(rows)(`${what}: %s`, (said) => {
      expect(tidySpoken(said)).toBe(said);
    });
  }
  it('there’s more of it than of what changes', () => {
    const count = (table: Record<string, unknown[]>) => Object.values(table).flat().length;
    expect(count(STAYS)).toBeGreaterThanOrEqual(count(CHANGES));
  });
});

/** A dictation as the model that writes as you talk gives it: each word, after those before it. */
const asTalked = (text: string): string => {
  const words = text.split(/\s+/u).filter(Boolean);
  return words
    .map((word, i) => heardWord(word, words.slice(0, i)))
    .filter(Boolean)
    .join(' ');
};
const everything = [...Object.values(CHANGES).flat(), ...Object.values(STAYS).flatMap((rows) => rows.map((text): [string, string] => [text, text]))];
const oneLine = (text: string) => text.split(/\s+/u).filter(Boolean).join(' ');

describe('words as they come (heardWord)', () => {
  it.each([
    // [the words before, the word, what shows for it]
    [[], 'Um,', ''],
    [['Um,'], 'maybe', 'Maybe'],
    [['Um,', 'uh'], 'maybe', 'Maybe'],
    [['It', 'um'], 'is', 'is'],
    [['I', 'think,'], 'um,', ''],
    [['I', 'think,', 'um,'], 'we', 'we'],
    [['Okay.', 'Um,'], 'we', 'We'],
    [[], 'uh', ''],
    [['uh'], 'huh', 'uh huh'],
    [['Uh'], 'oh,', 'Uh oh,'],
    [['uh,'], 'oh', 'oh'],
    [['word'], 'um', 'um'],
    [['amazon'], 'dot', 'dot'],
    [['five'], 'dollars', 'dollars'],
    // The end of a sentence: the whole sees to it, as what's before it has shown.
    [['wanted', 'to,'], 'uh.', 'uh.'],
    [['Okay.'], 'Um.', ''],
  ])('%j, then %s', (before, word, shows) => {
    expect(heardWord(word, before)).toBe(shows);
  });

  it('what shows as you talk, tidied once at the end, is what the whole would have been', () => {
    for (const [said, writes] of everything) {
      // In English alone, as that model is; and a lone hesitation shows as nothing, for the caller to see to.
      if (STAYS['other languages']!.includes(said) || ['Um.', 'Um, uh.'].includes(said)) continue;
      expect(tidySpoken(asTalked(said)), said).toBe(oneLine(writes));
    }
  });

  it('all it ever does is leave a word out, or raise a first letter', () => {
    for (const [said] of everything) {
      const shown = asTalked(said).toLowerCase().split(' ');
      const left = said.toLowerCase().split(/\s+/u).filter(Boolean);
      for (const word of shown.filter(Boolean)) {
        while (left.length > 0 && left[0] !== word) expect(left.shift(), said).toMatch(/^(?:u+m+|u+h+m*|e+r+m*)[.,…]*$/u);
        left.shift();
      }
    }
  });
});

describe('the last period', () => {
  it.each([
    ['I went there with my brother', 'I went there with my brother.'],
    ['It costs twenty dollars and ninety five cents', 'It costs $20.95.'],
    ['We can do it on Monday. I will be there with them', 'We can do it on Monday. I will be there with them.'],
    ['What is it? I think it is a bird', 'What is it? I think it is a bird.'],
    ['I think it is the other one um', 'I think it is the other one.'],
    ['It went up by twenty percent', 'It went up by 20%.'],
  ])('a statement with no mark: %s', (said, writes) => {
    expect(tidyWhole(said)).toEqual({ text: writes.slice(0, -1), period: true });
    expect(tidyWhole(writes)).toEqual({ text: writes, period: false });
  });

  it.each([
    // It has one.
    'I went there with my brother.',
    'I went there with my brother!',
    'I went there with my brother…',
    'He said “I went there with my brother”',
    'I went there (with my brother)',
    // It may ask.
    'what is the name of that bird',
    'Can you send it to me today',
    'do you think it is the one',
    'It is here. Is it the one that you want',
    'You are the one that went, right',
    'Anybody here who is for the first one',
    // It isn't over, or it's hardly a sentence.
    'I went there with my brother and',
    'The company has been going through some things and then',
    'It is the other one that I don’t',
    'We went straight through it and I absolutely',
    'I went there, and with my brother,',
    'I think it is the',
    'the second of May',
    'Buy milk',
    'Yes',
    // An address: a mark might be taken for part of it.
    'I saw it on example.com',
    'You can look at example.com/news',
    // Another language: not its business.
    'Ich bin mit dem Auto und dem Hund da',
    '',
  ])('left as it is: %s', (said) => {
    expect(tidyWhole(said)).toEqual({ text: said, period: false });
  });

  it('never after another mark', () => {
    for (const [said] of everything) {
      const { text, period } = tidyWhole(said);
      if (period) expect(text).toMatch(/[\p{L}\p{N}%]$/u);
    }
  });
});

describe('the whole', () => {
  it('tidied twice is tidied once', () => {
    for (const [, writes] of everything) expect(tidySpoken(writes), writes).toBe(writes);
  });

  it('any two of them together are each as they are alone', () => {
    const texts = everything.filter(([said]) => /[.!?]$/u.test(said) && !['Um.', 'Um, uh.', 'Um?', 'Hmm.'].includes(said));
    expect(texts.length).toBeGreaterThan(8);
    for (const [a, writesA] of texts) for (const [b, writesB] of texts) expect(tidySpoken(`${a} ${b}`)).toBe(`${writesA} ${writesB}`);
  });

  it('words it has no rule for all stay, as they are and in order, whatever is around them: 20,000 in random orders', () => {
    const kept = ['bread', 'Anna', 'blue', 'gardens', 'walks'];
    const rest = 'um uh er Um, uh. the The and a to is I with one two five twenty hundred thousand million half point percent percent. per cent dollars dollars, dollar euros pounds pence cents $5 7 2.5 dot com org co uk slash www um… uh? ( “ - . , — … “um” twenty-five 1,000'.split(' ');
    let seed = 811;
    const next = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    const plain = (text: string) => text.match(/bread|anna|blue|gardens|walks/giu) ?? [];
    for (let i = 0; i < 20_000; i++) {
      const said = Array.from({ length: 1 + next(14) }, () => (next(5) === 0 ? kept[next(kept.length)]! : rest[next(rest.length)]!)).join(' ');
      const { text } = tidyWhole(said);
      // (An address's name is in small letters, and an um before a word gives it its capital.)
      expect(plain(text).join(' ').toLowerCase(), said).toBe(plain(said).join(' ').toLowerCase());
      expect(text.length, said).toBeLessThanOrEqual(said.length);
    }
  });

  it('a long one takes a moment at most: no rule looks back at all of it', () => {
    const long = `${'um and the one hundred and twenty three example dot com slash '.repeat(3000)}end`;
    let looks = 0;
    const counted = new Proxy(String.prototype.toLowerCase, { apply: (target, self, args: []) => (looks++, Reflect.apply(target, self as string, args)) });
    const real = String.prototype.toLowerCase;
    String.prototype.toLowerCase = counted;
    try {
      tidySpoken(long);
    } finally {
      String.prototype.toLowerCase = real;
    }
    expect(looks / long.split(' ').length).toBeLessThan(60);
  });
});
