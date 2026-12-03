/**
 * What was said, as it's written (#811): hesitations left out, web addresses, prices and percentages as people type them, and a
 * last period. English only, by these rules alone.
 *
 * **When it isn't sure, it changes nothing.** A wrong change in somebody's message is worse than a price in words. So each rule
 * takes one plain form and leaves the rest: what it misses doesn't matter. To make one wider, first add to what stays in
 * spoken.test.ts. Only ever given a whole dictation's own words, once it has ended, never text that was typed.
 */

/** A word, the space before it and the marks after it. One with a quote or a bracket before it matches no rule, so it stays. */
interface Word {
  gap: string;
  core: string;
  close: string;
}

const MARKS = new Set('.,;:!?…)"\'”’]—–-');
const set = (words: string): ReadonlySet<string> => new Set(words.split(' '));

function wordsOf(text: string): Word[] {
  // The spaces are every other part: `\s+` and no more, so a long run of them takes no time.
  const parts = text.split(/(\s+)/u);
  const words: Word[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const part = parts[i]!;
    let end = part.length;
    while (end > 0 && MARKS.has(part[end - 1]!)) end--;
    if (part) words.push({ gap: parts[i - 1] ?? '', core: part.slice(0, end), close: part.slice(end) });
  }
  return words;
}

const low = (word: Word | undefined): string => word?.core.toLowerCase().replaceAll('’', "'") ?? '';
const ends = (word: Word | undefined): boolean => !word || /[.!?…]/u.test(word.close);
/** Nothing between it and the next word. */
const open = (word: Word | undefined): boolean => word?.close === '';
const capital = (word: Word): boolean => /^\p{Lu}/u.test(word.core);

/* ---------- Numbers ---------- */

const UNITS = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const TENS = '- - twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
/** What may be part of a number, or makes one of what's beside it. */
const NUMBERISH = new Set([...UNITS, ...TENS, ...'hundred thousand million billion trillion hundreds thousands millions point oh half quarter third dozen couple few several'.split(' ')]);
const DIGITS = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/u;
/** Those no other language has. */
const ENGLISH_NUMBERS = new Set([...UNITS, ...TENS, 'hundred', 'thousand'].filter((word) => word !== 'six' && word !== 'ten'));
const numberish = (word: Word | undefined): boolean => /\d/u.test(low(word)) || low(word).split('-').some((part) => NUMBERISH.has(part));

function spelled(n: number): string[] {
  if (n < 20) return n > 0 ? [UNITS[n]!] : [];
  if (n < 100) return [TENS[Math.floor(n / 10)]!, ...spelled(n % 10)];
  const [by, name] = n < 1000 ? [100, 'hundred'] : [1000, 'thousand'];
  return [...spelled(Math.floor(n / by)), name, ...spelled(n % by)];
}

/** From 1 to 999,999 and said in full, as *two hundred and five*. Never a year, or two numbers in a row (*five twenty*). */
function numberOf(said: readonly string[]): number | null {
  const words = said.filter((word, i) => !(word === 'and' && /^(?:hundred|thousand)$/u.test(said[i - 1] ?? '')));
  let all = 0;
  let part = 0;
  for (const word of words) {
    if (word === 'thousand') [all, part] = [part * 1000, 0];
    else if (word === 'hundred') part *= 100;
    else part += Math.max(UNITS.indexOf(word), TENS.indexOf(word) * 10, 0);
  }
  const n = all + part;
  return n > 0 && !(n > 2000 && n < 2100) && spelled(n).join(' ') === words.join(' ') ? n : null;
}

/* ---------- Which language ---------- */

/** Words of English and of none of the others the models write. (Not *do*, *as*, *so*, *was*, *to*, *me*, *on*, *an*, *in*, *six* or *ten*.) */
const ENGLISH = set(
  "the and with this that these those it you your yours they them their she what which when where there here because would could should have has had been were are think know want need going really people just about from into than then some something thing things very much other before after please yes yeah said says make made get got took look let's it's that's there's what's he's she's whose who how actually maybe right first last next our out over down off back good best new way work time day today tomorrow yesterday morning week month year house went gone done being doing having gave told saw knew thought wanted liked loved cost costs bought paid left came took found kept looks looked goes friend friends brother sister mother father money school morning only again together another something everyone someone many few little long great better",
);
const SHORTENED = /^[a-z]+(?:n't|'re|'ve|'ll|'m)$/u;
/** Never English, but for *LA* and *MIT*; nor is a word with a letter English hasn't. */
const OTHERS = set(
  'der das ist nicht ich wir ein eine einen dem und auf mit für zu zum um uhr bitte sie aber que não uma da para os eu meu minha tenho quero esta dia vez el los las es por una un mi pero muy cada le la les et pas je est une des du mon dans sur het een ik niet og det jeg ikke att och som til av ett il di che sono della nie się jest nu de en ja dat zo wil nem egy és azt jsem jako ali nije samo kako hola bonjour ciao gracias obrigado danke',
);
const NAMES_UM = /^u+m+$/u;

/** How many words are only English's; less than none if one is only another's. *um* itself is no sign of either. */
function english(words: readonly Word[]): number {
  let ours = 0;
  for (const word of words) {
    const text = low(word);
    if (NAMES_UM.test(text)) continue;
    if ((OTHERS.has(text) && word.core !== word.core.toUpperCase()) || /[^\p{ASCII}\p{P}\p{S}]/u.test(text)) return -1;
    if (ENGLISH.has(text) || SHORTENED.test(text) || text.split('-').some((part) => ENGLISH_NUMBERS.has(part))) ours++;
  }
  return ours;
}
/** So many, and it's clear. */
const CLEAR = 3;

/** A word this file has. */
const known = (word: Word | undefined): boolean => [ENGLISH, OPEN_ENDS, COMMON, DOES, SAYS, NUMBERISH].some((words) => words.has(low(word))) || SHORTENED.test(low(word));

/* ---------- Hesitations ---------- */

/** *um*, *uh*, *uhm*, *erm*, however long. Not *hmm*, *mm* or *ah*, which say something. */
const HESITATION = /^(?:[Uu](?:m+|h+m*)|[Ee]r+m+)$/u;
/** After these it's the word itself that's meant: *type um in the box*, *she was like, um, no*. */
const SAYS = set(
  'word words say says said saying spell spelled spelt called call type types typed typing write writes wrote written writing put puts enter entered add added insert remove removed delete deleted replace replaced change drop avoid ignore keep count cut find use uses used using hear hears heard go goes went going went like with without reply replied answer answered ask asked letters sound sounds',
);
/** After these it may be. */
const MAY_BE = set('a an the this that these those every each any no one my your his her our their is was are were be been does do did than as of for from between many much more less too out mr mrs ms dr madam');
/** Before these too: *um means one*. */
const OF_IT = set('mean means meant is was are has instead');
/** A sentence goes on after these, with no comma: *I think, um, we should go*. After others one stays: *red, um, blue and green*. */
const GOES_ON = set('i we you he she they it think know mean guess is are was were am be to the a an of and but if that can could will would should have had');

/** Whether it's one to leave out, with so many words that are only English around it. */
function hesitates(words: readonly Word[], at: number, ours: number): boolean {
  const [before, word, after] = [words[at - 1], words[at]!, words[at + 1]];
  // *uh huh*, *uh oh*, *nuh uh*, *uh uh*.
  if (low(word).startsWith('uh') && ((open(word) && /^(?:huh|oh|uh)$/u.test(low(after))) || (open(before) && /^n?uh$/u.test(low(before))))) return false;
  if (!HESITATION.test(word.core) && !(/^[Ee]r$/u.test(word.core) && word.close === ',' && (ends(before) || before!.close === ','))) return false;
  // With a quote, a dash or dots it says something.
  if (!/^[,.]?$/u.test(word.close) || (word.close === '.' && ends(before))) return false;
  if (SAYS.has(low(before))) return false;
  if (word.close === ',' && (ends(before) || before!.close === ',')) return ours > 0;
  if (ours < (low(word).startsWith('uh') ? 1 : CLEAR)) return false;
  // *Mr. Um*, *Um Kulthum*.
  if (capital(word) && (!ends(before) || MAY_BE.has(low(before)) || (open(word) && after && capital(after) && !/^i(?:'|$)/u.test(low(after))))) return false;
  if (!open(word)) return true;
  // Before a word it doesn't know it may be a name's or another language's: *um Kulthum*, *um acht*.
  return known(after) && !OF_IT.has(low(after)) && !(open(before) && MAY_BE.has(low(before)));
}

function withoutHesitations(words: readonly Word[]): Word[] {
  const ours = english(words);
  const um = (word: Word | undefined) => HESITATION.test(word?.core ?? '');
  // It's about them: *type um*, *um and uh are*.
  if (words.some((word, i) => um(word) && ((open(words[i - 1]) && SAYS.has(low(words[i - 1])) && low(words[i - 1]) !== 'like') || (/^(?:and|or)$/u.test(low(words[i - 1])) && um(words[i - 2]))))) return [...words];
  const out: Word[] = [];
  let gap: string | null = null;
  let raise = false;
  for (const [at, word] of words.entries()) {
    const last = out.at(-1);
    if (hesitates(words, at, ours)) {
      gap ??= word.gap;
      raise ||= capital(word) && ends(last);
      // The end of a sentence is the word's before it.
      if (last && word.close === '.') last.close = '.';
      else if (last?.close === ',' && word.close === ',' && GOES_ON.has(low(last))) last.close = '';
      continue;
    }
    out.push({ ...word, gap: gap ?? word.gap, core: raise && /^[a-z]+(?:['’][a-z]+)?$/u.test(word.core) ? word.core[0]!.toUpperCase() + word.core.slice(1) : word.core });
    gap = null;
    raise = false;
  }
  // Nothing else was said: that's the answer, then.
  return out.length > 0 ? out : [...words];
}

/* ---------- Web addresses ---------- */

/** Not *net*, which is also a thing to write programs with. */
const ENDINGS = set('com org edu gov io ai app dev co uk');
/** Never a site's name here: *is it dot com*, *go to buy dot com names*. */
const COMMON = set(
  "a an the this that these those it its he she him her his they them their theirs we us our ours you your yours i me my mine one ones some any all both each every no none not who whose what which when where why how if then than is isn't are was were be been am do does did have has had can could will would shall should may might must to of in on at by for from with as or and but so just only also too very even still yet now here there maybe perhaps probably definitely actually really usually mostly always never already either neither ending called spelled using under over buy buys bought sell sells sold own owns get gets got pick choose prefer register registered take try use used want need make makes keep put see go went going come say said type like site website page domain address link url web internet company business name names work home cheap free sale tv top time new old early whole other another same good bad best better big more most less first last next right wrong regular normal plain pure dot slash www http https",
);
const DAYS = set('monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december');
/** What comes right after an address that's over. */
const AFTER = set('and or for to is was if when because then please that which has but so you i we it there where are will can should');

/** The words before it set it off from what's before them: *go to*, *bought it on*, *my site is*. With its capital, a few more do. */
function setOff(words: readonly Word[], at: number): boolean {
  const [before, first] = [words[at - 1], words[at - 2]];
  if (!before || !open(before)) return false;
  const [by, earlier] = [low(before), first && open(first) ? low(first) : ''];
  if (by === 'visit') return true;
  if (by === 'to') return /^(?:go|went)$/u.test(earlier);
  if (/^(?:on|at|from)$/u.test(by) && /^(?:com|org|edu|gov)$/u.test(low(words[at + 2]))) return /^(?:it|this|them|one|us|me|up|is|it's|was|bought|found|saw|look|order|ordered|read)$/u.test(earlier);
  if (by === 'is' && /^(?:site|website|address|domain|url|link)$/u.test(earlier)) return true;
  if (!capital(words[at]!) || DAYS.has(low(words[at]))) return false;
  // *Amazon dot com or Google dot com*
  if (by === 'or' || by === 'and') return ENDINGS.has(earlier) && low(words[at - 3]) === 'dot';
  return /^(?:maybe|like|use|try|see|check)$/u.test(by);
}

/** An address said from `at` on: how many words it is, and how it's written. */
function addressAt(words: readonly Word[], at: number): { count: number; text: string; close: string } | null {
  const word = (text: string, pattern: RegExp) => pattern.test(text) && !COMMON.has(text);
  const label = (i: number) => words[i] !== undefined && word(low(words[i]), /^[a-z0-9][a-z0-9-]*[a-z0-9]$/u) && !numberish(words[i]);
  const dots = (i: number) => open(words[i - 1]) && words[i]?.core === 'dot' && open(words[i]);
  if (!dots(at + 1) || !(low(words[at]) === 'www' || (label(at) && setOff(words, at)))) return null;
  let next = at + 1;
  while (dots(next) && label(next + 1)) next += 2;
  if (next === at + 1 || !ENDINGS.has(low(words[next - 1])) || (next === at + 3 && low(words[at]) === 'www')) return null;
  let text = words.slice(at, next).filter((_, i) => i % 2 === 0).map(low).join('.');
  while (open(words[next - 1]) && low(words[next]) === 'slash' && open(words[next]) && words[next + 1] && word(low(words[next + 1]), /^[a-z0-9]+$/u)) {
    text += `/${low(words[next + 1])}`;
    next += 2;
  }
  // It goes on, in a way that's another name, or no address: *dot com stocks*, *slash about us*.
  if (open(words[next - 1]) && words[next] && !AFTER.has(low(words[next]))) return null;
  return { count: next - at, text, close: words[next - 1]!.close };
}

/* ---------- Prices and percentages ---------- */

/** Before a number that begins with *one*, or it's somebody else's one: *I gave the first one hundred dollars*. */
const ONE = set("cost costs is was it's pay paid for about than by over under spend spent earn earned owe i'm");
const NUMBERED = set('chapter page room route figure table level step phase stage part section version number windows iphone season episode row line column gate flight bus track lane unit apartment team group grade class day week month quarter year exit model area size act scene verse article age aged song book movie film show album');
const PEOPLE = set('people kids children adults those anyone everyone women men');
/** How far another number may make this one part of something else: *four out of every five dollars*. */
const NEAR = 4;

/** Whether the number from `from` on is one of its own, and not the amount's. */
function apart(words: readonly Word[], from: number, said: readonly string[]): boolean {
  const [first, before] = [words[from - 2], words[from - 1]];
  if (!before || !open(before)) return false;
  const [text, earlier] = [low(before), low(first)];
  // *Chapter five*, *type five dollars*, *Ocean's eleven*; *since May twenty*, *my Pixel nine*.
  if (NUMBERED.has(text) || SAYS.has(text) || (text.endsWith("'s") && !ENGLISH.has(text)) || (capital(before) && !ends(first) && !/^i(?:'|$)/u.test(text))) return true;
  // *When I was five*, *kids under five*.
  if ((/^(?:am|was|is|turned)$/u.test(text) && /^(?:i|he|she)$/u.test(earlier)) || (/^(?:over|under)$/u.test(text) && PEOPLE.has(earlier))) return true;
  // *In two thousand* is a year.
  return said.join(' ') === 'two thousand' && /^(?:in|since|by|until|till|before|after|from|of)$/u.test(text);
}

/** An amount whose unit is at `at`: from which word, to which, and how it's written. */
function amountAt(words: readonly Word[], at: number, ours: number): { from: number; to: number; text: string } | null {
  const sign = { dollars: '$', euros: '€', percent: '%' }[words[at]!.core];
  if (!sign) return null;
  const joins = (i: number) => words[i]?.core === 'and' && /^(?:hundred|thousand)$/u.test(words[i - 1]?.core ?? '');
  let from = at;
  while (open(words[from - 1]) && (numberish(words[from - 1]) || (from < at && joins(from - 1)))) from--;
  if (from === at) return null;
  const said = words.slice(from, at).flatMap((word) => (DIGITS.test(word.core) ? [word.core] : low(word).split('-')));
  // *5 dollars* is said in other languages too; *five dollars* isn't. *The one percent*, *not one percent*.
  if (ours < CLEAR && !said.some((word) => ENGLISH_NUMBERS.has(word))) return null;
  if (apart(words, from, said) || (said[0] === 'one' && !ONE.has(low(words[from - 1])))) return null;
  // Never with *one* before the point (*at one point five percent of them left*), and dollars have cents.
  const point = sign === '%' && said[0] !== 'one' ? said.indexOf('point') : -1;
  const digits = point > 0 ? said.slice(point + 1).map((word) => UNITS.indexOf(word)) : [];
  if (digits.some((digit) => digit < 0 || digit > 9)) return null;
  const n = numberOf(digits.length > 0 ? said.slice(0, point) : said);
  const number = DIGITS.test(said[0]!) && said.length === 1 ? said[0]! : n === null ? null : n < 1000 ? String(n) : `${Math.floor(n / 1000)},${String(n % 1000).padStart(3, '0')}`;
  if (!number) return null;
  let to = at;
  let rest = digits.length > 0 ? `.${digits.join('')}` : '';
  if (sign !== '%' && open(words[at]) && words[at + 1]?.core === 'and' && open(words[at + 1]) && !number.includes('.')) {
    let last = at + 2;
    while (open(words[last]) && numberish(words[last])) last++;
    const cents = words[last]?.core === 'cents' ? numberOf(words.slice(at + 2, last).flatMap(({ core }) => core.split('-'))) : null;
    if (cents !== null && cents < 100) [to, rest] = [last, `.${String(cents).padStart(2, '0')}`];
  }
  for (let i = 1; i <= NEAR; i++) if (numberish(words[from - i]) || numberish(words[to + i]) || /^(?:cents|change)$/u.test(low(words[to + i]))) return null;
  // *five hundred dollars' worth*
  if (!/^[.,;:!?…]*$/u.test(words[to]!.close)) return null;
  return { from, to, text: sign === '%' ? `${number}${rest}%` : `${sign}${number}${rest}` };
}

/* ---------- The last period ---------- */

const WHO = set('i we he she they it this that there');
/** After one of them, or after a few words that begin with *the*, *my* or *our*: it's a statement's. */
const DOES = set("am is are was were have has had will would can could should must shall might did do does don't didn't won't can't couldn't wouldn't isn't wasn't aren't weren't haven't hasn't think thought know knew need want wanted went like liked love loved hope said saw made took came told cost costs looks works needs says seems means");
const SHORT_FOR = /^(?:we|he|she|they|it|that|there)'(?:s|re|ve|ll|d)$/u;
/** In it there may be a question, or something that isn't a sentence. */
const ASKS = set("what which who whom whose how why where when what's who's where's how's any anyone anybody anything okay ok wonder wondering mind care sound wanna innit yours following follows dot slash underscore");
/** *you* after these is whom it's done to, or who you think does it. After another word a question may begin: *I'm going out you want to come*. */
const TO_YOU = set('to for with from about of like want need tell told ask asked give gave send show see help thank fetch think hope know that if');
const TURNS = /^(?:(?:do|does|did|is|are|am|was|were|has|have|had|can|could|will|would|shall|should|may|might|must)(?:n't)?|can't|won't|ain't)$/u;
/** One that ends so asks (*…, right*), or isn't over. */
const OPEN_ENDS = set(
  "right huh eh correct yeah yes no and or but so because if the a an to of for with at in on from by as than that my his her our their i is are was were um uh erm like then not don't didn't doesn't can't couldn't won't wouldn't isn't wasn't very really just already maybe absolutely actually something he she we they going gonna wanna",
);
/** Fewer words than this may be anything: a name, a heading, an answer. */
const SENTENCE = 5;

/** *I …*, *it was …*, *the meeting is …*: whether a sentence begins as statements do. */
function states(sentence: readonly Word[]): boolean {
  const [first, second, ...more] = sentence.slice(0, 5).map(low);
  if (/^i(?:'|$)/u.test(first!) || SHORT_FOR.test(first!)) return true;
  if (WHO.has(first!)) return DOES.has(second!);
  // *The way it was* and *the one that is* are no sentences.
  const does = more.findIndex((word) => TURNS.test(word));
  return /^(?:the|my|our)$/u.test(first!) && does >= 0 && ![second!, ...more.slice(0, does)].some((word) => WHO.has(word));
}

/** Whether what was said last is plainly a statement with no mark at its end. `words` as they were said, before any became one. */
function wantsPeriod(words: readonly Word[]): boolean {
  let from = words.length - 1;
  while (from > 0 && !ends(words[from - 1])) from--;
  const sentence = words.slice(from);
  const last = sentence.at(-1)!;
  if (sentence.length < SENTENCE || !open(last) || !/^[a-z'’-]+$/iu.test(last.core) || numberish(last) || OPEN_ENDS.has(low(last))) return false;
  const may = (word: Word, i: number): boolean => {
    const [text, next] = [low(word), low(sentence[i + 1])];
    if (ASKS.has(text) || (text === 'that' && next === 'work') || (/^your?$/u.test(next) && !TO_YOU.has(text))) return true;
    // Turned round, it asks: *do they know*, *wasn't it*. After a comma something else may begin.
    if (i > 0 && TURNS.test(text) && WHO.has(next)) return true;
    return word !== last && !open(word) && !(word.close === ',' && /^(?:and|but|so|because)$/u.test(next));
  };
  return states(sentence) && !sentence.some(may) && english(words) >= CLEAR;
}

/* ---------- The whole ---------- */

/**
 * All of a dictation, once it has ended, as it's written. `period`: it's plainly a statement with no mark at its end. One goes there if
 * nothing comes after it, which is the box's to know.
 */
export function tidySpoken(text: string): { text: string; period: boolean } {
  const words = withoutHesitations(wordsOf(text));
  if (words.length === 0) return { text, period: false };
  const end = text.slice(text.trimEnd().length);
  const period = end === '' && wantsPeriod(words);
  const ours = english(words);
  let out: Word[] = [];
  if (ours < 0) out.push(...words);
  else {
    for (let at = 0; at < words.length; at++) {
      const address = addressAt(words, at);
      out.push(address ? { gap: words[at]!.gap, core: address.text, close: address.close } : words[at]!);
      if (address) at += address.count - 1;
    }
    // Another that isn't plain: all of them as they were said (*example.com or dot org*).
    if (out.some((word) => low(word) === 'dot')) out = [...words];
    for (let at = 0; at < out.length; at++) {
      const amount = amountAt(out, at, ours);
      if (!amount) continue;
      out.splice(amount.from, amount.to - amount.from + 1, { gap: out[amount.from]!.gap, core: amount.text, close: out[amount.to]!.close });
      at = amount.from;
    }
  }
  return { text: out.map((word) => word.gap + word.core + word.close).join('') + end, period };
}
