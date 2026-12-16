/**
 * A title that names a move-in or a move-out, put in step with what the
 * inspection is now.
 *
 * The office changes a move-in into a move-out, or back, in the console (#791).
 * Every title written before that still names the old kind: the Jobber job's
 * "Zone 2 - Move in inspection", the visit's, a job made here. The office,
 * 2026-12-17: "when we rename the tilte or all should renamed too including all
 * the titles that points out to it". The user chose to swap the kind's words
 * and keep the rest of the title, so the zone stays: "Zone 2 - Move out
 * inspection".
 *
 * Only a title that names the other kind alone is changed, and only those
 * words, written as they were ("Move in" -> "Move out", "move-in" ->
 * "move-out", "MOVEIN" -> "MOVEOUT"). A title naming both kinds, neither, or
 * already the right one comes back as it is, and so does any title of an
 * inspection that is neither a move-in nor a move-out. The words are the ones
 * the Jobber sync reads a type from (`DEFAULT_VISIT_TYPE_RULES`).
 */
const MOVE_WORDS = /\b(move)([\s-]?)(in|out)\b/gi;

type MoveKind = 'MOVE_IN' | 'MOVE_OUT';

const kindOf = (word: string): MoveKind => (word.toLowerCase() === 'in' ? 'MOVE_IN' : 'MOVE_OUT');

/** "in" -> "out" and back, in the case the title wrote it. */
function swapped(word: string): string {
  const to = word.toLowerCase() === 'in' ? 'out' : 'in';
  if (word === word.toUpperCase()) return to.toUpperCase();
  if (word[0] === word[0].toUpperCase()) return to[0].toUpperCase() + to.slice(1);
  return to;
}

/** The kinds a title names, by the move-in and move-out words in it. */
export function moveKindsNamed(title: string): Set<MoveKind> {
  return new Set([...title.matchAll(MOVE_WORDS)].map((match) => kindOf(match[3])));
}

export function titleForInspectionType(title: string, inspectionType: string): string;
export function titleForInspectionType(title: string | null, inspectionType: string): string | null;
export function titleForInspectionType(
  title: string | null | undefined,
  inspectionType: string,
): string | null | undefined;
export function titleForInspectionType(title: string | null | undefined, inspectionType: string) {
  if (!title || (inspectionType !== 'MOVE_IN' && inspectionType !== 'MOVE_OUT')) return title;
  const named = moveKindsNamed(title);
  if (named.size !== 1 || named.has(inspectionType)) return title;
  return title.replace(MOVE_WORDS, (_whole, move: string, gap: string, word: string) => `${move}${gap}${swapped(word)}`);
}
