'use client';

import {
  CHECKLIST_ITEM_KIND_LABEL,
  CHECKLIST_QUESTION_KINDS,
  MAX_CHECKLIST_ITEMS,
  checklistInputSchema,
  type Checklist,
  type ChecklistInput,
  type ChecklistItemKind,
} from '@texasrenters/shared';
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

/**
 * Jobber's checklist editor (the office, 2026-12-22, with Jobber's Settings >
 * Checklists on screen: "can we have this feature in our app?"), laid out as
 * Jobber's: "Manage checklist" at the side -- the title, "Automatically attach
 * to new jobs", then "Add section" and its eight kinds of question -- and the
 * checklist itself beside it, read top to bottom, a section over its questions.
 *
 * A line is moved with its arrows where Jobber drags it. Jobber's second
 * switch, for assessments, is not here: this app has no assessments.
 */

/** A line as it is typed: a dropdown's choices as text, one a line. */
interface Draft {
  /** For React only: a line has no id of its own. */
  key: number;
  kind: ChecklistItemKind;
  label: string;
  choices: string;
}

let nextKey = 0;
const draftOf = (kind: ChecklistItemKind, label = '', options: readonly string[] = []): Draft => ({
  key: (nextKey += 1),
  kind,
  label,
  choices: options.join('\n'),
});

const inputOf = (name: string, autoAttachJobs: boolean, drafts: readonly Draft[]): ChecklistInput => ({
  name: name.trim(),
  autoAttachJobs,
  items: drafts.map((draft) => ({
    kind: draft.kind,
    label: draft.label.trim(),
    options:
      draft.kind === 'DROPDOWN'
        ? draft.choices
            .split('\n')
            .map((choice) => choice.trim())
            .filter(Boolean)
        : [],
    required: false,
  })),
});

export function ChecklistEditorDialog({
  checklist,
  open,
  onOpenChange,
  onSave,
  saving,
  failure,
}: {
  /** The one being changed; null for a new one. */
  checklist: Checklist | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (input: ChecklistInput) => void;
  saving: boolean;
  /** Why the server refused the last Save, in its words. */
  failure: string | null;
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="flex h-[90vh] w-[64rem] max-w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[64rem]">
        {/* Mounted as it opens, so it starts from the checklist and not from what was typed last. */}
        {open ? <Editor checklist={checklist} failure={failure} onCancel={() => onOpenChange(false)} onSave={onSave} saving={saving} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function Editor({
  checklist,
  onSave,
  onCancel,
  saving,
  failure,
}: {
  checklist: Checklist | null;
  onSave: (input: ChecklistInput) => void;
  onCancel: () => void;
  saving: boolean;
  failure: string | null;
}) {
  const [name, setName] = useState(checklist?.name ?? '');
  const [autoAttachJobs, setAutoAttachJobs] = useState(checklist?.autoAttachJobs ?? false);
  const [drafts, setDrafts] = useState<Draft[]>(() => (checklist?.items ?? []).map((item) => draftOf(item.kind, item.label, item.options)));
  const [problem, setProblem] = useState<string | null>(null);
  const full = drafts.length >= MAX_CHECKLIST_ITEMS;

  const add = (kind: ChecklistItemKind) => setDrafts((before) => [...before, draftOf(kind)]);
  const change = (key: number, to: Partial<Draft>) => setDrafts((before) => before.map((draft) => (draft.key === key ? { ...draft, ...to } : draft)));
  const move = (index: number, by: -1 | 1) =>
    setDrafts((before) => {
      const to = index + by;
      if (to < 0 || to >= before.length) return before;
      const after = [...before];
      [after[index], after[to]] = [after[to]!, after[index]!];
      return after;
    });

  const save = () => {
    const input = inputOf(name, autoAttachJobs, drafts);
    const parsed = checklistInputSchema.safeParse(input);
    if (!parsed.success) return setProblem(parsed.error.issues[0]?.message ?? 'That is not valid.');
    setProblem(null);
    onSave(parsed.data);
  };

  return (
    <form
      className="flex min-h-0 flex-1 flex-col text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <div className="flex shrink-0 items-center gap-3 border-b px-5 py-3">
        <DialogTitle className="text-heading min-w-0 flex-1 truncate text-xl">
          {checklist ? `Edit ${checklist.name}` : 'New Checklist'}
        </DialogTitle>
        <Button disabled={saving} onClick={onCancel} type="button" variant="outline">
          Cancel
        </Button>
        <Button disabled={saving} type="submit">
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </div>
      {problem || failure ? (
        <p className="text-destructive border-b px-5 py-2" role="alert">
          {problem ?? failure}
        </p>
      ) : null}
      <div className="grid min-h-0 flex-1 sm:grid-cols-[17rem_minmax(0,1fr)]">
        <aside aria-label="Manage checklist" className="space-y-4 overflow-y-auto border-r px-5 py-4">
          <h3 className="text-heading font-semibold">Manage checklist</h3>
          <div className="space-y-1">
            <Label htmlFor="checklist-title">Form title</Label>
            <Input id="checklist-title" maxLength={120} onChange={(event) => setName(event.target.value)} value={name} />
          </div>
          <label className="flex cursor-pointer items-center justify-between gap-3">
            <span id="checklist-auto-attach">Automatically attach to new jobs</span>
            <Switch aria-labelledby="checklist-auto-attach" checked={autoAttachJobs} onCheckedChange={setAutoAttachJobs} />
          </label>
          <p className="text-muted-foreground text-xs">On every new job made in this app from the Schedule. A visit Jobber has keeps Jobber’s checklists.</p>
          <div className="space-y-2 border-t pt-3">
            <h4 className="font-semibold">Checklist contents</h4>
            <p className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">Layout options</p>
            <AddButton disabled={full} label="Add section" onClick={() => add('SECTION')} />
            <p className="text-muted-foreground pt-1 text-xs font-semibold tracking-wide uppercase">Custom questions</p>
            <p className="text-muted-foreground text-xs">Select the type of question you’d like to ask</p>
            {CHECKLIST_QUESTION_KINDS.map((kind) => (
              <AddButton disabled={full} key={kind} label={CHECKLIST_ITEM_KIND_LABEL[kind]} onClick={() => add(kind)} />
            ))}
          </div>
        </aside>
        <div className="bg-muted/30 min-h-0 overflow-y-auto px-5 py-4">
          {drafts.length ? (
            <ol aria-label="Checklist contents" className="space-y-2">
              {drafts.map((draft, index) => {
                const what = draft.kind === 'SECTION' ? 'Section' : 'Question';
                return (
                  <li
                    className={cn('bg-card rounded-md border px-3 py-2', draft.kind === 'SECTION' ? 'border-l-primary mt-4 border-l-4 first:mt-0' : 'ml-4')}
                    key={draft.key}
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-muted-foreground w-40 shrink-0 text-xs">{CHECKLIST_ITEM_KIND_LABEL[draft.kind]}</span>
                      <Input
                        aria-label={`${what} ${index + 1}`}
                        className={draft.kind === 'SECTION' ? 'font-semibold' : undefined}
                        maxLength={300}
                        onChange={(event) => change(draft.key, { label: event.target.value })}
                        placeholder={draft.kind === 'SECTION' ? 'Section name' : 'Question'}
                        value={draft.label}
                      />
                      <button
                        aria-label={`Move line ${index + 1} up`}
                        className="text-muted-foreground hover:text-heading rounded p-1 disabled:opacity-30"
                        disabled={index === 0}
                        onClick={() => move(index, -1)}
                        type="button"
                      >
                        <ArrowUpIcon className="size-4" />
                      </button>
                      <button
                        aria-label={`Move line ${index + 1} down`}
                        className="text-muted-foreground hover:text-heading rounded p-1 disabled:opacity-30"
                        disabled={index === drafts.length - 1}
                        onClick={() => move(index, 1)}
                        type="button"
                      >
                        <ArrowDownIcon className="size-4" />
                      </button>
                      <button
                        aria-label={`Remove line ${index + 1}`}
                        className="text-muted-foreground hover:text-destructive rounded p-1"
                        onClick={() => setDrafts((before) => before.filter((other) => other.key !== draft.key))}
                        type="button"
                      >
                        <Trash2Icon className="size-4" />
                      </button>
                    </div>
                    {draft.kind === 'DROPDOWN' ? (
                      <Textarea
                        aria-label={`Choices of question ${index + 1}`}
                        className="mt-2 ml-42 min-h-24 w-auto"
                        onChange={(event) => change(draft.key, { choices: event.target.value })}
                        placeholder="The choices, one on a line"
                        value={draft.choices}
                      />
                    ) : null}
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className="text-muted-foreground py-10 text-center">Nothing in it yet. Add a section or a question from the side.</p>
          )}
        </div>
      </div>
    </form>
  );
}

function AddButton({ label, onClick, disabled }: { label: string; onClick: () => void; disabled: boolean }) {
  return (
    <Button className="w-full justify-start" disabled={disabled} onClick={onClick} size="sm" type="button" variant="outline">
      <PlusIcon className="size-4" />
      {label}
    </Button>
  );
}
