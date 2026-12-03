/**
 * What was said, as it's written (#811): hesitations left out, web addresses and amounts of money and percentages as people
 * write them. English only, by these rules alone.
 *
 * **When it isn't sure, it changes nothing.** A wrong change in somebody's message is worse than a price in words. So each rule
 * asks for everything around the words to be what it should: a number that's a whole number, a name with nothing before it that
 * could be part of it. spoken.test.ts has more of what stays than of what changes.
 *
 * Only ever given a dictation's own words, never text that was typed. Two ways in:
 * - `heardWord`, as words come one by one and show at once. What has shown never changes, so it only leaves hesitations out.
 * - `tidySpoken`, for the whole once it ends. After the first way it does the rest; alone (a model that writes when you stop), all.
 */

/* ---------- Words ---------- */

/** A word and what's around it: the space before it, its brackets and quotes, its own letters, and the punctuation after. */
interface Word {
  gap: string;
  open: string;
  core: string;
  close: string;
}

const PARTS = /^([("'“‘[]*)(.*?)([.,;:!?…)"'”’\]—–-]*)$/su;

function wordOf(text: string, gap = ''): Word {
  const [, open = '', core = '', close = ''] = PARTS.exec(text) ?? [];
  return { gap, open, core, close };
}

const wordsOf = (text: string): Word[] => [...text.matchAll(/(\s*)(\S+)/gu)].map(([, gap, word]) => wordOf(word!, gap));
const low = (word: Word | undefined): string => word?.core.toLowerCase().replaceAll('’', "'") ?? '';
const ends = (word: Word | undefined): boolean => !word || /[.!?…]["'”’)\]]*$/u.test(word.close);
/** Nothing between it and the next word. */
const open = (word: Word): boolean => word.close === '';
const set = (words: string): ReadonlySet<string> => new Set(words.trim().split(/\s+/));

/* ---------- Hesitations ---------- */

/** *um*, *uh*, *uhm*, *erm*, however long. Not *hmm*, *mm* or *ah*, which say something. As a word begins or not: never *UM*. */
const HESITATION = /^(?:[Uu](?:u*m+|u*h+m*)|[Ee]e*r+m+)$/u;
/** After these it's the word itself that's meant: *the word um*, *people who say um*. */
const MEANT = set('word words say says said saying spell spelled spelt called an');

function hesitates(word: Word, before: Word | undefined): boolean {
  if (word.open || /["'”’)\]?!]/u.test(word.close)) return false;
  // Set off by commas, or it could be anything (*ER*, *er* in another language).
  if (/^[Ee]r$/u.test(word.core)) return word.close === ',' && (ends(before) || before!.close === ',');
  return HESITATION.test(word.core) && !(before && open(before) && MEANT.has(low(before)));
}

const raised = (text: string): string => (/^\p{Ll}[\p{Ll}'’]*$/u.test(text) ? text[0]!.toUpperCase() + text.slice(1) : text);

/** The word as it shows, its gap kept, with all that was said before it; null for one that's left out. */
function heard(words: readonly Word[], at: number): Word[] {
  const word = words[at]!;
  const before = words[at - 1];
  if (hesitates(word, before)) {
    // *… to, uh.* ends a sentence: tidySpoken gives the end to the word before, which has shown by now.
    return /[.…]/u.test(word.close) && !/^(?:…|\.{2,})$/u.test(word.close) && !ends(before) ? [word] : [];
  }
  // How far back nothing showed.
  let from = at;
  while (from > 0 && hesitates(words[from - 1]!, words[from - 2])) from--;
  if (from === at) return [word];
  // *uh huh* and *uh oh* say something, and the first half was left out a moment ago.
  if (low(before) === 'uh' && open(before!) && /^(?:huh|oh)$/iu.test(word.core)) return [before!, word];
  // The sentence began with what was left out.
  for (let i = from; i < at - 1; i++) if (ends(words[i])) from = i + 1;
  return [!ends(before) && ends(words[from - 1]) && /^\p{Lu}/u.test(words[from]!.core) ? { ...word, core: raised(word.core) } : word];
}

/**
 * As words come one by one, from a model that writes English alone: what to show for `word`, with the punctuation it came with,
 * after all the words that were said `before` it, those left out too. Empty for a hesitation. (*uh huh* comes whole, as its
 * second word does.)
 */
export function heardWord(word: string, before: readonly string[]): string {
  // No further back than a run of hesitations goes.
  const said = [...before.slice(-12), word].map((text) => wordOf(text));
  return heard(said, said.length - 1)
    .map(written)
    .join(' ');
}

/* Which language: um is a word in German and Portuguese, er in German and Danish. */
const ENGLISH = set("the and to of is that it you for have with this but not are was we they i'm i what or if can my do be on as at so it's don't there how when would could should about just like think know want need");
const OTHERS = set('und der die das ist nicht ich wir ein eine den dem mit auf für que não uma de da para com os o é el los las es y por una un le la les et pas je est une het een ik niet van og och det jeg ikke är att på en som til av ett il di che non sono jest nie się');

function english(words: readonly Word[]): boolean {
  let ours = 0;
  let theirs = 0;
  for (const word of words) {
    if (ENGLISH.has(low(word))) ours++;
    else if (OTHERS.has(low(word))) theirs++;
  }
  return ours > theirs;
}

function withoutHesitations(words: readonly Word[]): Word[] {
  const out: Word[] = [];
  /** The space before the words just left out: the next one's, unless a line begins there. */
  let gap: string | null = null;
  for (const [at, word] of words.entries()) {
    const shown = heard(words, at);
    const last = out.at(-1);
    if (shown.length === 1 && shown[0] === word && last && hesitates(word, words[at - 1])) {
      // The end of the sentence it was at the end of.
      last.close = last.close.replace(/[,;:—–-]+$/u, '') + word.close;
      continue;
    }
    if (gap === null || word.gap.includes('\n')) gap = word.gap;
    for (const [i, one] of shown.entries()) {
      out.push({ ...one, gap: i === 0 ? (gap ?? one.gap) : one.gap });
      gap = null;
    }
  }
  return out;
}

/* ---------- Web addresses ---------- */

/** Endings people use and say, none of them a word that could follow *dot* by itself (*dot in*, *dot it*, *dot me*). */
const ENDINGS = set('com org net edu gov io co ai app dev uk ca au nz ie eu de fr tv info biz');
/** What can come right before an address. After any other word, that word may be part of the name: *new york times dot com*. */
const BEFORE = set(
  'to at on from or and maybe is was are via called visit see check try use using open like by for with of in into about than then slash site website page address link url domain go goto browse search load it\'s that\'s its as not but just also either both only www',
);
const THE = set('the a an this that these those my your his her our their its every each any some no which what another one');
/** The time when there were many, and what they were: *early dot com days*. */
const ERA = set(
  'bubble boom bust burst crash era age days day years year company companies startup startups start-up start-ups business businesses stock stocks millionaire millionaires billionaire billionaires craze crisis world investor investors firm firms venture ventures mania frenzy period entrepreneur entrepreneurs thing things guys guy money collapse fever gold rush',
);
/** What can follow a path's last word without being more of it: *slash news and then*. Not *slash about us*. */
const AFTER = set('and or for to is was in on if when because then please that has which at with from but so you i we it now there where are will can should');
/** Names of things that aren't sites: .NET's. */
const DOT_NET = set('asp vb ado');
const LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/iu;

const name = (word: Word | undefined): boolean => {
  const text = low(word);
  return Boolean(word && LABEL.test(word.core) && text !== 'dot' && text !== 'slash' && !BEFORE.has(text) && !THE.has(text) && !NUMBER_WORDS.has(text));
};

/** An address said from `at` on: its words' number, and how it's written. */
function addressAt(words: readonly Word[], at: number): { count: number; text: string } | null {
  const first = words[at]!;
  const before = words[at - 1];
  if (!name(first) && low(first) !== 'www') return null;
  if (before && open(before) && !BEFORE.has(low(before))) return null;
  const labels = [first];
  let next = at + 1;
  while (open(labels.at(-1)!) && low(words[next]) === 'dot' && !words[next]!.open && open(words[next]!) && words[next + 1] && !words[next + 1]!.open && (name(words[next + 1]) || ENDINGS.has(low(words[next + 1])))) {
    labels.push(words[next + 1]!);
    next += 2;
  }
  // *example dot co uk*.
  if (low(labels.at(-1)) === 'co' && open(labels.at(-1)!) && low(words[next]) === 'uk') labels.push(words[next++]!);
  const last = labels.at(-1)!;
  if (labels.length < 2 || !ENDINGS.has(low(last)) || (low(last) === 'net' && DOT_NET.has(low(first)))) return null;
  // *dot com* is a word of its own here, or goes on in a way that's no address.
  if (open(last) && (ERA.has(low(words[next])) || low(words[next]) === 'dot')) return null;
  const begins = ends(before);
  let text = labels.map((label, i) => (i === 0 && begins ? label.core : low(label))).join('.');
  let close = last.close;
  while (close === '' && low(words[next]) === 'slash' && open(words[next]!)) {
    const part = words[next + 1];
    const after = words[next + 2];
    if (!part || part.open || !/^[a-z0-9][a-z0-9_-]*$/iu.test(part.core) || THE.has(low(part))) break;
    // *slash about us*: which words are the path's isn't said. *slash google dot com*: it's "or".
    if (open(part) && after && low(after) !== 'slash' && !AFTER.has(low(after))) break;
    text += `/${low(part)}`;
    close = part.close;
    next += 2;
  }
  return { count: next - at, text: first.open + text + close };
}

/* ---------- Amounts ---------- */

const UNITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const SCALES = set('million billion trillion');
const NUMBER_WORDS: ReadonlySet<string> = new Set([...UNITS, ...TENS.filter(Boolean), 'hundred', 'thousand', ...SCALES, 'half', 'point']);
const DIGITS = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/u;

const numeric = (text: string): boolean => DIGITS.test(text) || text.split('-').every((part) => NUMBER_WORDS.has(part));

/** Twenty-five of *twenty five*; from 1 to 99, all of it or nothing. */
function small(said: readonly string[]): number | null {
  const [one, two, ...more] = said;
  if (!one || more.length > 0) return null;
  const tens = TENS.indexOf(one);
  if (tens > 1) {
    if (two === undefined) return tens * 10;
    const unit = UNITS.indexOf(two);
    return unit > 0 && unit < 10 ? tens * 10 + unit : null;
  }
  const unit = UNITS.indexOf(one);
  return two === undefined && unit > 0 ? unit : null;
}

/** Up to 9,999 of *nine hundred and fifty*, *twelve hundred*; and *a hundred*. */
function hundreds(said: readonly string[]): number | null {
  const at = said.indexOf('hundred');
  if (at < 0) return small(said);
  const many = at === 1 && said[0] === 'a' ? 1 : small(said.slice(0, at));
  // Twelve hundred, never twenty hundred.
  if (many === null || (many > 9 && many % 10 === 0)) return null;
  const rest = said.slice(at + 1);
  if (rest.length === 0) return many * 100;
  const under = small(rest[0] === 'and' ? rest.slice(1) : rest);
  return under === null ? null : many * 100 + under;
}

/** A whole number under a million in words, all of them used; or none. */
function whole(said: readonly string[]): number | null {
  const at = said.indexOf('thousand');
  if (at < 0) return hundreds(said);
  const many = at === 1 && said[0] === 'a' ? 1 : hundreds(said.slice(0, at));
  if (many === null || many > 999) return null;
  const rest = said.slice(at + 1);
  if (rest.length === 0) return many * 1000;
  const under = hundreds(rest[0] === 'and' ? rest.slice(1) : rest);
  return under === null || under > 999 ? null : many * 1000 + under;
}

const grouped = (n: number): string => String(n).replace(/\B(?=(?:\d{3})+$)/gu, ',');

/** As a number's written: *1,250*, *2.5*, *3 million*. `plain`: with no decimals, so cents can follow. */
function amount(said: readonly string[]): { text: string; plain: boolean } | null {
  const scale = SCALES.has(said.at(-1) ?? '') ? said.at(-1)! : null;
  const words = scale ? said.slice(0, -1) : said;
  if (words.length === 1 && DIGITS.test(words[0]!)) return { text: words[0]! + (scale ? ` ${scale}` : ''), plain: !scale && !words[0]!.includes('.') };
  const point = words.indexOf('point');
  let text: string | null = null;
  if (point > 0) {
    const ahead = whole(words.slice(0, point));
    const after = words.slice(point + 1).map((word) => UNITS.indexOf(word));
    if (ahead !== null && words[0] !== 'a' && after.length > 0 && after.every((digit) => digit >= 0 && digit < 10)) text = grouped(ahead) + '.' + after.join('');
  } else {
    const n = whole(words);
    // A million is a million: *feels like a million dollars*.
    if (n !== null && !(scale && words[0] === 'a')) text = grouped(n);
  }
  return text === null ? null : { text: text + (scale ? ` ${scale}` : ''), plain: !scale && point < 0 };
}

/** *that one dollar*, *not even one dollar*: which, or none. */
const NOT_AN_AMOUNT: ReadonlySet<string> = new Set([...THE, 'not', 'even', 'single', 'only']);
/** About how many, or one end of a range: what follows isn't a number by itself. */
const ABOUT = set('couple few several many half quarter dozen dozens hundreds thousands millions point times');
const BETWEEN = set('or to and through');

/** The number right before `at`, all of it: where it starts, and its words. None if what's before it makes it another one. */
function numberBefore(words: readonly Word[], at: number): { from: number; said: string[] } | null {
  const said: string[] = [];
  let from = at;
  for (let i = at - 1; i >= 0 && open(words[i]!); i--) {
    const text = low(words[i]);
    const next = low(words[i + 1]);
    const inside = text === 'and' ? i + 1 < at && numeric(next) && /^(?:hundred|thousand)$/u.test(low(words[i - 1])) && open(words[i - 1]!) : text === 'a' && /^(?:hundred|thousand|million|billion)$/u.test(next) && i + 1 < at;
    if (!inside && !numeric(text)) break;
    said.unshift(...(DIGITS.test(text) ? [text] : text.split('-')));
    from = i;
    if (words[i]!.open) break;
  }
  if (from === at) return null;
  const before = words[from - 1];
  if (before && !ends(before)) {
    const text = low(before);
    if (ABOUT.has(text) || numeric(text)) return null;
    // *twenty or thirty dollars*, *two and a half*.
    if (BETWEEN.has(text) && open(before) && words[from - 2] && (numeric(low(words[from - 2])) || ABOUT.has(low(words[from - 2])))) return null;
    if (text === 'a' && open(before) && ABOUT.has(low(words[from - 2]))) return null;
  }
  return { from, said };
}

/** The number from `at` on, up to a word that's `unit`. */
function numberTo(words: readonly Word[], at: number, unit: RegExp): { to: number; value: number } | null {
  let to = at;
  while (words[to] && open(words[to]!) && !unit.test(low(words[to])) && to - at < 3) to++;
  if (to === at || !words[to] || !unit.test(low(words[to]))) return null;
  const said = words.slice(at, to).flatMap((word) => low(word).split('-'));
  const value = said.length === 1 && /^\d{1,2}$/u.test(said[0]!) ? Number(said[0]) : small(said);
  return value === null || value < 1 ? null : { to, value };
}

const MONEY: Readonly<Record<string, { sign: string; part: RegExp; needsPart?: boolean }>> = {
  dollars: { sign: '$', part: /^cents?$/u },
  euros: { sign: '€', part: /^cents?$/u },
  // Alone they may be what something weighs.
  pounds: { sign: '£', part: /^(?:pence|pennies|penny)$/u, needsPart: true },
};

/** An amount whose unit is at `at`: from which word, to which, and how it's written. */
function amountAt(words: readonly Word[], at: number): { from: number; to: number; text: string } | null {
  const unit = words[at]!;
  const kind = low(unit);
  // Half written already, as a model may: *$5 and 95 cents*.
  const sign = /^([$€£])\d{1,3}(?:,?\d{3})*$/u.exec(kind)?.[1];
  if (sign) {
    const part = open(unit) && low(words[at + 1]) === 'and' && open(words[at + 1]!) ? numberTo(words, at + 2, sign === '£' ? MONEY['pounds']!.part : MONEY['dollars']!.part) : null;
    return part && { from: at, to: part.to, text: `${unit.core}.${String(part.value).padStart(2, '0')}` };
  }
  if (unit.open) return null;
  const cent = kind === 'cent' && low(words[at - 1]) === 'per' && open(words[at - 1]!);
  if (kind === 'percent' || cent) {
    const number = numberBefore(words, cent ? at - 1 : at);
    // *a hundred percent sure*, *the one percent*.
    if (!number || number.said[0] === 'a' || (number.said.join(' ') === 'one' && THE.has(low(words[number.from - 1])))) return null;
    const value = amount(number.said);
    return value && !SCALES.has(number.said.at(-1)!) ? { from: number.from, to: at, text: `${value.text}%` } : null;
  }
  const money = kind === 'dollar' ? MONEY['dollars'] : Object.hasOwn(MONEY, kind) ? MONEY[kind] : undefined;
  if (!money) return null;
  const number = numberBefore(words, at);
  if (!number) return null;
  // *a five dollar bill* says it another way; *one dollar* doesn't, but for *that one dollar*.
  if (kind === 'dollar' && (number.said.join(' ') !== 'one' || NOT_AN_AMOUNT.has(low(words[number.from - 1])) || (open(unit) && words[at + 1]))) return null;
  const value = amount(number.said);
  if (!value) return null;
  const whole = { from: number.from, to: at, text: money.sign + value.text };
  const next = words[at + 1];
  if (!open(unit) || !next) return money.needsPart ? null : whole;
  // *five dollars ninety five*: likely $5.95, and not said so.
  if (numeric(low(next))) return null;
  if (low(next) === 'and' && open(next)) {
    const after = low(words[at + 2]);
    const part = numberTo(words, at + 2, money.part);
    if (part) return value.plain ? { from: number.from, to: part.to, text: `${whole.text}.${String(part.value).padStart(2, '0')}` } : null;
    if (after === 'a' || after === 'change' || after === 'some') return null;
    // *five dollars and twenty*: nothing says of what.
    if (numeric(after)) {
      let i = at + 2;
      while (words[i] && numeric(low(words[i])) && open(words[i]!)) i++;
      if (!words[i] || numeric(low(words[i]))) return null;
    }
  }
  return money.needsPart ? null : whole;
}

/* ---------- The last period ---------- */

/** A sentence that begins so asks, or may. */
const ASKS = set(
  "what when where who whom whose which why how is are am was were do does did can could will would shall should may might must have has had isn't aren't wasn't weren't don't doesn't didn't can't couldn't won't wouldn't shouldn't haven't hasn't hadn't what's where's who's how's when's why's any anyone anybody",
);
/** In the middle of one they may begin a question that nothing parts from what's before it: *but how can I*. */
const ASKS_INSIDE = set("what which who whom whose how why where what's who's where's how's why's anyone anybody");
const TURNS = set("do does did are is was were am can could will would shall should have has had don't doesn't didn't aren't isn't can't couldn't won't wouldn't shouldn't haven't hasn't");
const WHO = set('you we they he she it i there this that these those');
/** One that ends so asks (*…, right*), or isn't over. */
const OPEN_ENDS = set("right huh eh correct okay ok yeah no and or but so because if the a an to of for with at in on from by as than that my your his her our their i is are was were um uh erm like then not don't didn't doesn't can't couldn't won't wouldn't isn't wasn't very really just maybe absolutely actually i he she we they who which what when where how going gonna wanna");
/** Fewer words than this may be anything: a name, a heading, an answer. */
const SENTENCE = 5;

/** Whether what was said last is plainly a statement with no mark at its end. `words` as they were said, before any became one. */
function wantsPeriod(words: readonly Word[]): boolean {
  const last = words.at(-1)!;
  if (!open(last) || last.open || !/[\p{L}\p{N}%]$/u.test(last.core) || OPEN_ENDS.has(low(last))) return false;
  let from = words.length - 1;
  while (from > 0 && !ends(words[from - 1])) from--;
  const sentence = words.slice(from);
  // *do you know*: turned round, it asks. *what it is* is as likely one as the other.
  const asks = sentence.some((word, i) => i > 0 && (ASKS_INSIDE.has(low(word)) || (TURNS.has(low(word)) && WHO.has(low(sentence[i + 1])))));
  return sentence.length >= SENTENCE && !ASKS.has(low(sentence[0])) && !asks && english(words);
}

/* ---------- The whole ---------- */

const written = (word: Word): string => word.open + word.core + word.close;

/**
 * All of a dictation, once it has ended, as it's written. Text in another language keeps its hesitations, which are words there.
 * With a period at the end where it's plainly a statement that has no mark, but not if more text comes right after it (`follows`).
 */
export function tidySpoken(text: string, { follows = false }: { follows?: boolean } = {}): string {
  const all = wordsOf(text);
  const end = /\s*$/u.exec(text)![0];
  const words = english(all) ? withoutHesitations(all) : all.map((word) => ({ ...word }));
  // Nothing else was said: that's the answer, then.
  if (words.length === 0) return text;
  const period = !follows && wantsPeriod(words);

  for (let at = 0; at < words.length; at++) {
    const address = words[at + 1] && addressAt(words, at);
    if (address) words.splice(at, address.count, { ...wordOf(address.text), gap: words[at]!.gap });
  }
  for (let at = 0; at < words.length; at++) {
    const found = amountAt(words, at);
    if (!found) continue;
    const { gap, open: before } = words[found.from]!;
    words.splice(found.from, found.to - found.from + 1, { gap, open: before, core: found.text, close: words[found.to]!.close });
    at = found.from;
  }
  // An address is for clicking, and a mark may be taken for part of it.
  if (period && !/[./]\p{L}/u.test(words.at(-1)!.core)) words.at(-1)!.close = '.';
  return words.map((word) => word.gap + written(word)).join('') + end;
}
