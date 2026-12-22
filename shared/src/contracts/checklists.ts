import { z } from 'zod';

/**
 * The office's own checklists (the office, 2026-12-22, with Jobber's Settings
 * > Checklists on screen: "can we have this feature in our app?"). A checklist
 * is a name and what it asks, made once and attached to visits: by hand in
 * Edit visit, or to every new job made in this app when "Auto attach" is on.
 *
 * What it asks is a list read top to bottom, as Jobber's editor lays one out: a
 * section, or a question of one of Jobber's kinds under the section before it. Answers are not kept yet: a checklist on a visit
 * says what is to be checked.
 */
export const CHECKLIST_ITEM_KINDS = [
  'SECTION',
  'SHORT_ANSWER',
  'LONG_ANSWER',
  'DROPDOWN',
  'CHECKBOX',
  'NUMBER',
  'IMAGES',
  'DATE',
  'SIGNATURE',
] as const;
export type ChecklistItemKind = (typeof CHECKLIST_ITEM_KINDS)[number];

/** In Jobber's words and its order: "Add section" under Layout options, then its Custom questions. */
export const CHECKLIST_ITEM_KIND_LABEL: Record<ChecklistItemKind, string> = {
  SECTION: 'Section',
  SHORT_ANSWER: 'Short answer',
  LONG_ANSWER: 'Long answer',
  DROPDOWN: 'Dropdown (single choice)',
  CHECKBOX: 'Checkbox',
  NUMBER: 'Numerical answer',
  IMAGES: 'Upload images',
  DATE: 'Date picker',
  SIGNATURE: 'Signature',
};

/** The kinds that ask something: every one but a section. */
export const CHECKLIST_QUESTION_KINDS = CHECKLIST_ITEM_KINDS.filter((kind) => kind !== 'SECTION');

/** As many as Jobber allows an account. */
export const MAX_CHECKLISTS = 100;
export const MAX_CHECKLIST_ITEMS = 100;
export const MAX_DROPDOWN_OPTIONS = 60;

export const checklistItemSchema = z
  .object({
    kind: z.enum(CHECKLIST_ITEM_KINDS),
    label: z.string().trim().min(1, 'Give each question its words.').max(300),
    /** A dropdown's choices; empty for every other kind. */
    options: z.array(z.string().trim().min(1).max(100)).max(MAX_DROPDOWN_OPTIONS),
    required: z.boolean(),
  })
  .superRefine((item, context) => {
    if (item.kind === 'DROPDOWN' && item.options.length < 1)
      context.addIssue({ code: 'custom', path: ['options'], message: 'Give a dropdown at least one choice.' });
    if (item.kind !== 'DROPDOWN' && item.options.length)
      context.addIssue({ code: 'custom', path: ['options'], message: 'Only a dropdown has choices.' });
    if (item.kind === 'SECTION' && item.required)
      context.addIssue({ code: 'custom', path: ['required'], message: 'A section heading is not answered.' });
  });
export type ChecklistItem = z.infer<typeof checklistItemSchema>;

export const checklistInputSchema = z.object({
  name: z.string().trim().min(1, 'Give the checklist a name.').max(120),
  /** On every new job made in this app. */
  autoAttachJobs: z.boolean(),
  items: z.array(checklistItemSchema).max(MAX_CHECKLIST_ITEMS, `A checklist holds at most ${MAX_CHECKLIST_ITEMS} lines.`),
});
export type ChecklistInput = z.infer<typeof checklistInputSchema>;

export interface Checklist extends ChecklistInput {
  id: string;
  updatedAt: string;
}

/** How many of its lines are questions: a section heading asks nothing. */
export const checklistQuestionCount = (items: readonly Pick<ChecklistItem, 'kind'>[]): number =>
  items.filter((item) => item.kind !== 'SECTION').length;
