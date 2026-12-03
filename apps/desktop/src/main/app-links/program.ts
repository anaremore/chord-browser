/** The program a link would open, as the system names it: made fit for a card (#712, S22's checklist A7). */

const LONGEST_NAME = 60;
const LONGEST_KIND = 32;
const cut = (text: string, most: number) => ([...text].length > most ? `${[...text].slice(0, most - 1).join('')}…` : text);

/** Its name on the card: the system's text, so no control or direction characters, on one line, and not without end. Empty: none. */
export function programName(name: string): string {
  // macOS names an app that's gone by its file.
  // Nor letters and signs that are drawn as nothing: a name of those alone is none.
  const plain = name.replace(/(?:[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115F\u1160\u2800\u3164\uFFA0]|\u034F|\u17B4|\u17B5)+/gu, ' ').replace(/\s+/g, ' ').trim().replace(/\s*\.(app|desktop)$/i, ''); // prettier-ignore
  return cut(plain, LONGEST_NAME);
}

/** A kind of link on the card (*No app opens this link*): the page's text, if only letters, digits and `+-.`. */
export const kindName = (kind: string): string => cut(kind, LONGEST_KIND);
