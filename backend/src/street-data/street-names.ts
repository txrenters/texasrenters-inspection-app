/**
 * A street's name as it is found by: lower case, the post's short forms, and
 * without a direction in front -- so "North Fry Road", "N Fry Rd" and "fry rd"
 * are one street to look for, as the Census writes "N Fry Rd".
 */

const DIRECTIONS: Record<string, string> = {
  north: 'n',
  south: 's',
  east: 'e',
  west: 'w',
  northeast: 'ne',
  northwest: 'nw',
  southeast: 'se',
  southwest: 'sw',
};
const SHORT_DIRECTIONS = new Set(Object.values(DIRECTIONS));

/** The post's street endings, and the words the Census shortens in a road's name. */
const SHORT_WORDS: Record<string, string> = {
  avenue: 'ave',
  boulevard: 'blvd',
  circle: 'cir',
  court: 'ct',
  cove: 'cv',
  crossing: 'xing',
  drive: 'dr',
  expressway: 'expy',
  freeway: 'fwy',
  highway: 'hwy',
  lane: 'ln',
  parkway: 'pkwy',
  place: 'pl',
  road: 'rd',
  square: 'sq',
  street: 'st',
  terrace: 'ter',
  trail: 'trl',
  county: 'co',
  saint: 'st',
};

/** The words of a street as typed or as the Census has it, in the forms above. */
export function streetWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[.,#]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => DIRECTIONS[word] ?? SHORT_WORDS[word] ?? word);
}

/** The words without a direction in front, where a name follows it: "n fry rd" is found as "fry rd". */
export function withoutLeadingDirection(words: readonly string[]): string[] {
  return words.length > 1 && SHORT_DIRECTIONS.has(words[0]!) ? words.slice(1) : [...words];
}

/** What a street is stored and found under. */
export const streetBaseKey = (name: string) => withoutLeadingDirection(streetWords(name)).join(' ');

/** A house number and what follows it, from a typed line; null where the line does not start with one. */
export function typedAddress(typed: string): { number: number; words: string[]; zip: string | null } | null {
  const match = /^\s*(\d{1,6})\s+(\S.*)$/.exec(typed);
  if (!match) return null;
  const number = Number(match[1]);
  if (!(number > 0)) return null;
  let words = streetWords(match[2]!);
  // A ZIP at the end narrows it; the state says nothing the ZIP does not.
  let zip: string | null = null;
  const last = words[words.length - 1];
  if (last && /^\d{5}$/.test(last) && words.length > 1) {
    zip = last;
    words = words.slice(0, -1);
  }
  words = words.filter((word, index) => !(index > 0 && (word === 'tx' || word === 'texas')));
  return { number, words: withoutLeadingDirection(words), zip };
}

/** A LIKE pattern for names that start with these words, with its own wildcards made plain. */
export const startsWith = (prefix: string) => `${prefix.replace(/[\\%_]/g, (wild) => `\\${wild}`)}%`;
