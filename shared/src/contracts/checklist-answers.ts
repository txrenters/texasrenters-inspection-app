import { z } from 'zod';

import type { ChecklistItem, ChecklistItemKind } from './checklists.js';

/**
 * A checklist filled in on a visit (the office, 2026-12-22, of what was still
 * missing beside Jobber: "okay do it make sure it is done"). The answers are
 * the visit's own: the same checklist on another visit starts empty.
 *
 * A checklist's lines have no ids -- it is a list, and Jobber's own repeats a
 * question ("Description:" under each of four jobs) -- so an answer is held by
 * its line's place and that line's words. Read back, it stands only while the
 * line at that place still says the same and is the same kind: a checklist
 * edited since does not put an old answer under a new question.
 *
 * Pictures and a signature are taken on the phone; they are not answered here
 * yet, and a line of either kind is drawn and says so.
 */

/** The kinds answered on the web today. */
export const ANSWERABLE_KINDS: readonly ChecklistItemKind[] = ['SHORT_ANSWER', 'LONG_ANSWER', 'DROPDOWN', 'CHECKBOX', 'NUMBER', 'DATE'];

export const MAX_ANSWER_TEXT = 4000;

export const checklistAnswerSchema = z.object({
  /** The line's place in the checklist, 0 first. */
  index: z.number().int().min(0).max(999),
  /** The line's words when it was answered. */
  label: z.string().min(1).max(300),
  /** Text, a choice, or a date as `YYYY-MM-DD`; a number; ticked or not. */
  value: z.union([z.string().max(MAX_ANSWER_TEXT), z.number().finite(), z.boolean()]),
});
export type ChecklistAnswer = z.infer<typeof checklistAnswerSchema>;

export const checklistAnswersInputSchema = z.object({
  answers: z
    .array(checklistAnswerSchema)
    .max(200)
    .refine((answers) => new Set(answers.map((answer) => answer.index)).size === answers.length, 'A question is answered once.'),
});
export type ChecklistAnswersInput = z.infer<typeof checklistAnswersInputSchema>;

/** A checklist on a visit with what has been answered. */
export interface VisitChecklistFill {
  checklist: { id: string; name: string; items: ChecklistItem[] };
  /** Only the answers that still stand against the checklist as it is now. */
  answers: ChecklistAnswer[];
  /** When it was last saved, and by whom; null until it is. */
  savedAt: string | null;
  savedBy: string | null;
}

/** Whether an answer says anything: an empty box, and a box not ticked, say nothing. */
export const answerSaysSomething = (value: ChecklistAnswer['value']): boolean =>
  typeof value === 'string' ? value.trim().length > 0 : typeof value === 'boolean' ? value : true;

/**
 * What is wrong with an answer to this line, in the office's words; null when
 * it is one the line takes. A line that is not there, a section, and a kind
 * not answered here are all refused.
 */
export function answerProblem(item: ChecklistItem | undefined, answer: ChecklistAnswer): string | null {
  if (!item) return 'That question is not in the checklist any more. Open it again.';
  if (item.label !== answer.label) return `"${answer.label}" is not the question at that place any more. Open the checklist again.`;
  const { value } = answer;
  switch (item.kind) {
    case 'SHORT_ANSWER':
    case 'LONG_ANSWER':
      return typeof value === 'string' ? null : `${item.label} takes words.`;
    case 'DROPDOWN':
      return typeof value === 'string' && (value === '' || item.options.includes(value)) ? null : `${item.label} takes one of its choices.`;
    case 'CHECKBOX':
      return typeof value === 'boolean' ? null : `${item.label} is ticked or not.`;
    case 'NUMBER':
      return typeof value === 'number' ? null : `${item.label} takes a number.`;
    case 'DATE':
      return typeof value === 'string' && (value === '' || /^\d{4}-\d{2}-\d{2}$/.test(value)) ? null : `${item.label} takes a date.`;
    default:
      return `${item.label} is not answered here.`;
  }
}

/** The answers that still stand against the checklist as it is now, and say something. */
export function standingAnswers(items: readonly ChecklistItem[], answers: readonly ChecklistAnswer[]): ChecklistAnswer[] {
  return answers.filter((answer) => answerProblem(items[answer.index], answer) === null && answerSaysSomething(answer.value));
}

/** How many of a checklist's questions can be answered here: every kind but a section, pictures and a signature. */
export const answerableCount = (items: readonly Pick<ChecklistItem, 'kind'>[]): number =>
  items.filter((item) => ANSWERABLE_KINDS.includes(item.kind)).length;
