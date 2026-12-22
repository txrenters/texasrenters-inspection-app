'use client';

import {
  MAX_VISIT_LINE_ITEMS,
  NO_VISIT_EXTRAS,
  checklistQuestionCount,
  visitLineTotalCents,
  visitLinesTotalCents,
  type JobberLineItemCatalog,
  type VisitChecklist,
  type VisitExtras,
  type VisitExtrasInput,
  type VisitLineItem,
} from '@texasrenters/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ClipboardListIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api';
import { useChecklists } from '@/lib/checklists';

import { ChecklistFillDialog } from './checklist-fill-dialog';

/**
 * The checklists and line items of a visit only this app has (the office,
 * 2026-12-22, with Jobber's Edit visit beside ours: "can we also add
 * checklists and line items? this one is for in app test only"). Laid out as
 * Jobber's: a checklist a row with its bin and "Add Checklist" under them; a
 * line a name over its description, then quantity, unit price and total.
 *
 * Kept in this app only. A checklist is one of the office's own, made under
 * Settings > Checklists; its answers are not kept here yet.
 */

const extrasKey = (inspectionId: string) => ['admin', 'inspections', inspectionId, 'visit-extras'] as const;
const extrasPath = (inspectionId: string) => `/api/v1/admin/inspections/${encodeURIComponent(inspectionId)}/visit-extras`;

/** One read of this app's own row as a window opens; nothing is asked of Jobber. */
export function useVisitExtras(inspectionId: string | null | undefined, enabled = true) {
  const query = useQuery({
    queryKey: extrasKey(inspectionId ?? ''),
    queryFn: ({ signal }) => api<VisitExtras>(extrasPath(inspectionId!), { signal }),
    enabled: enabled && Boolean(inspectionId),
    staleTime: 60_000,
  });
  // Whatever answered, the windows are handed lists: an older server knows nothing of these.
  const data = query.data && Array.isArray(query.data.checklists) && Array.isArray(query.data.lineItems) ? query.data : undefined;
  return { ...query, data };
}

export function useSaveVisitExtras() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ inspectionId, extras }: { inspectionId: string; extras: VisitExtrasInput }) =>
      api<VisitExtras>(extrasPath(inspectionId), { method: 'PUT', body: JSON.stringify(extras) }),
    onSuccess: (saved, { inspectionId }) => client.setQueryData(extrasKey(inspectionId), saved),
  });
}

/**
 * Jobber's Products & Services, for a line's name to be picked from: the read
 * the New work window makes, under its key, so the two share one copy for ten
 * minutes. Asked for only once a line is being written, not as the window opens.
 */
function useLineItemCatalog(enabled: boolean) {
  return useQuery({
    queryKey: ['admin', 'jobber', 'line-items'] as const,
    queryFn: ({ signal }) => api<JobberLineItemCatalog>('/api/v1/admin/integrations/jobber/day/line-items', { signal }),
    enabled,
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

/** "$39.99" for 3999. */
export const centsLabel = (cents: number): string =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);

/** A line as it is being typed: the numbers as text, so "1." and an empty box are not rewritten under the cursor. */
export interface LineDraft {
  name: string;
  description: string;
  quantity: string;
  unitPrice: string;
}

export const lineDraftOf = (line: VisitLineItem): LineDraft => ({
  name: line.name,
  description: line.description,
  quantity: String(line.quantity),
  unitPrice: (line.unitPriceCents / 100).toFixed(2),
});

/** The lines as they are saved, or what is wrong with one, in the office's words. */
export function linesOfDrafts(drafts: readonly LineDraft[]): { lines: VisitLineItem[] } | { problem: string } {
  const lines: VisitLineItem[] = [];
  for (const draft of drafts) {
    const name = draft.name.trim();
    // A row added and left empty is not a line.
    if (!name && !draft.description.trim() && !Number(draft.quantity) && !Number(draft.unitPrice)) continue;
    if (!name) return { problem: 'Give each line item a name, or remove it.' };
    const quantity = Number(draft.quantity || 0);
    const unitPrice = Number(draft.unitPrice || 0);
    if (!Number.isFinite(quantity) || quantity < 0) return { problem: `The quantity of ${name} is not a number.` };
    if (!Number.isFinite(unitPrice) || unitPrice < 0) return { problem: `The unit price of ${name} is not an amount.` };
    lines.push({ name, description: draft.description.trim(), quantity: Math.round(quantity * 100) / 100, unitPriceCents: Math.round(unitPrice * 100) });
  }
  return { lines };
}

const draftCents = (draft: LineDraft): number => {
  const quantity = Number(draft.quantity || 0);
  const unitPrice = Number(draft.unitPrice || 0);
  return Number.isFinite(quantity) && Number.isFinite(unitPrice) ? visitLineTotalCents({ quantity, unitPriceCents: Math.round(unitPrice * 100) }) : 0;
};

/** Jobber's Checklists column of Edit visit: each one attached with its bin, and Add Checklist for the rest. */
export function VisitChecklistsEditor({
  checklists,
  onChange,
  loading,
}: {
  checklists: readonly VisitChecklist[];
  onChange: (checklists: VisitChecklist[]) => void;
  loading: boolean;
}) {
  // The office's own, read once as the window opens: this app's rows, nothing of Jobber's.
  const all = useChecklists();
  const left = (all.data ?? []).filter((checklist) => !checklists.some((on) => on.id === checklist.id));
  /*
   * Jobber's own: "Add Checklist" opens a list under it, a "Search checklists" box over the names, inside the
   * window (the office, 2026-12-22, of the menu this was: "it opens new pop up window"). It was a menu drawn
   * over the page, which lay across the window's Save bar.
   */
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState('');
  const found = left.filter((checklist) => checklist.name.toLowerCase().includes(search.trim().toLowerCase()));
  if (loading) return <p className="text-muted-foreground">Reading…</p>;
  return (
    <div className="space-y-2">
      {checklists.length ? (
        <ul aria-label="Checklists on this visit" className="space-y-1.5">
          {checklists.map(({ id, name }) => (
            <li className="flex items-center gap-2 rounded-md border px-2.5 py-1.5" key={id}>
              <ClipboardListIcon className="text-muted-foreground size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{name}</span>
              <button
                aria-label={`Remove ${name}`}
                className="text-muted-foreground hover:text-destructive rounded p-0.5"
                onClick={() => onChange(checklists.filter((other) => other.id !== id))}
                type="button"
              >
                <Trash2Icon className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {left.length ? (
        <div className="space-y-1.5">
          <Button aria-expanded={adding} onClick={() => setAdding(!adding)} size="sm" type="button" variant="outline">
            <PlusIcon className="size-4" />
            Add Checklist
          </Button>
          {adding ? (
            <div className="bg-popover rounded-md border shadow-sm">
              <Input
                aria-label="Search checklists"
                autoFocus
                className="rounded-b-none border-0 border-b shadow-none focus-visible:ring-0"
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search checklists"
                value={search}
              />
              <ul aria-label="Checklists to add" className="max-h-48 overflow-y-auto py-1">
                {found.map((checklist) => (
                  <li key={checklist.id}>
                    <button
                      className="hover:bg-accent w-full px-3 py-2 text-left"
                      onClick={() => {
                        onChange([...checklists, { id: checklist.id, name: checklist.name, questions: checklistQuestionCount(checklist.items) }]);
                        setAdding(false);
                        setSearch('');
                      }}
                      type="button"
                    >
                      {checklist.name}
                    </button>
                  </li>
                ))}
                {found.length ? null : <li className="text-muted-foreground px-3 py-2">No checklist by that name</li>}
              </ul>
            </div>
          ) : null}
        </div>
      ) : all.data && all.data.length === 0 ? (
        <p className="text-muted-foreground text-xs">
          No checklists yet.{' '}
          <Link className="text-primary underline" href="/checklists">
            Make one in Checklists
          </Link>
        </p>
      ) : null}
    </div>
  );
}

/**
 * Jobber's Line items box of Edit visit. A name typed as one of Jobber's
 * Products & Services brings its description and price with it, and a
 * quantity of one; anything else is a line of the office's own.
 */
export function VisitLineItemsEditor({
  drafts,
  onChange,
  loading,
}: {
  drafts: readonly LineDraft[];
  onChange: (drafts: LineDraft[]) => void;
  loading: boolean;
}) {
  const catalog = useLineItemCatalog(drafts.length > 0).data?.items ?? [];
  const set = (index: number, change: Partial<LineDraft>) => onChange(drafts.map((draft, at) => (at === index ? { ...draft, ...change } : draft)));
  const named = (index: number, name: string) => {
    const found = catalog.find((option) => option.name.toLowerCase() === name.trim().toLowerCase());
    const draft = drafts[index]!;
    if (!found) return set(index, { name });
    set(index, {
      name: found.name,
      description: draft.description || (found.description ?? ''),
      quantity: Number(draft.quantity) ? draft.quantity : '1',
      unitPrice: found.unitPrice === null ? draft.unitPrice : found.unitPrice.toFixed(2),
    });
  };
  const total = drafts.reduce((sum, draft) => sum + draftCents(draft), 0);
  return (
    <section aria-label="Line items" className="rounded-md border px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">Line items</h3>
        <Button
          disabled={loading || drafts.length >= MAX_VISIT_LINE_ITEMS}
          onClick={() => onChange([...drafts, { name: '', description: '', quantity: '1', unitPrice: '' }])}
          size="sm"
          type="button"
        >
          <PlusIcon className="size-4" />
          Add Line Item
        </Button>
      </div>
      {loading ? (
        <p className="text-muted-foreground mt-1">Reading…</p>
      ) : drafts.length ? (
        <>
          <div aria-hidden className="text-muted-foreground mt-3 grid grid-cols-[minmax(0,1fr)_5rem_6rem_6rem_1.5rem] gap-2 text-[11px] font-semibold tracking-wide uppercase">
            <span>Product/Service</span>
            <span className="text-right">Quantity</span>
            <span className="text-right">Unit price</span>
            <span className="text-right">Total</span>
            <span />
          </div>
          <datalist id="visit-line-catalog">
            {catalog.map((option) => (
              <option key={option.id} value={option.name} />
            ))}
          </datalist>
          <ul className="mt-1 space-y-2">
            {drafts.map((draft, index) => (
              // By position: a line has no id until it is saved, and the list is only added to at its end or cut.
              <li className="grid grid-cols-[minmax(0,1fr)_5rem_6rem_6rem_1.5rem] items-start gap-2" key={index}>
                <div className="space-y-1">
                  <Input
                    aria-label={`Line ${index + 1} name`}
                    list="visit-line-catalog"
                    maxLength={200}
                    onChange={(event) => named(index, event.target.value)}
                    placeholder="Name"
                    value={draft.name}
                  />
                  <Textarea
                    aria-label={`Line ${index + 1} description`}
                    className="min-h-14"
                    maxLength={2000}
                    onChange={(event) => set(index, { description: event.target.value })}
                    placeholder="Description"
                    value={draft.description}
                  />
                </div>
                <Input
                  aria-label={`Line ${index + 1} quantity`}
                  className="text-right"
                  inputMode="decimal"
                  min={0}
                  onChange={(event) => set(index, { quantity: event.target.value })}
                  step="0.01"
                  type="number"
                  value={draft.quantity}
                />
                <Input
                  aria-label={`Line ${index + 1} unit price`}
                  className="text-right"
                  inputMode="decimal"
                  min={0}
                  onChange={(event) => set(index, { unitPrice: event.target.value })}
                  placeholder="0.00"
                  step="0.01"
                  type="number"
                  value={draft.unitPrice}
                />
                <p aria-label={`Line ${index + 1} total`} className="py-2 text-right tabular-nums">
                  {centsLabel(draftCents(draft))}
                </p>
                <button
                  aria-label={`Remove line ${index + 1}`}
                  className="text-muted-foreground hover:text-destructive mt-2 rounded p-0.5"
                  onClick={() => onChange(drafts.filter((_, at) => at !== index))}
                  type="button"
                >
                  <Trash2Icon className="size-4" />
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-2 border-t pt-2 text-right font-semibold tabular-nums">Total {centsLabel(total)}</p>
        </>
      ) : (
        <p className="text-muted-foreground mt-1">No line items</p>
      )}
    </section>
  );
}

/** Visit details' line items, read only: Jobber's "No line items" when there are none. */
export function VisitLineItemsRead({ extras }: { extras: VisitExtras | undefined }) {
  const lines = (extras ?? NO_VISIT_EXTRAS).lineItems;
  if (!lines.length) return <p className="text-muted-foreground italic">No line items</p>;
  return (
    <div aria-label="Line items" role="group">
      <h3 className="font-semibold">Line items</h3>
      <ul className="mt-1 divide-y">
        {lines.map((line, index) => (
          <li className="flex items-start gap-3 py-1.5" key={index}>
            <div className="min-w-0 flex-1">
              <p>{line.name}</p>
              {line.description ? <p className="text-muted-foreground text-xs whitespace-pre-line">{line.description}</p> : null}
            </div>
            <p className="text-muted-foreground shrink-0 tabular-nums">
              {line.quantity} × {centsLabel(line.unitPriceCents)}
            </p>
            <p className="w-20 shrink-0 text-right tabular-nums">{centsLabel(visitLineTotalCents(line))}</p>
          </li>
        ))}
      </ul>
      <p className="border-t pt-1.5 text-right font-semibold tabular-nums">Total {centsLabel(visitLinesTotalCents(lines))}</p>
    </div>
  );
}

/**
 * Visit details' Checklists tab: each checklist on the visit with how much of it is answered, and the
 * window that fills it in (2026-12-22). `inspectionId`: the visit; without one there is nothing to fill in.
 */
export function VisitChecklistsRead({ extras, inspectionId }: { extras: VisitExtras | undefined; inspectionId?: string | null }) {
  const on = (extras ?? NO_VISIT_EXTRAS).checklists;
  const [filling, setFilling] = useState<{ id: string; name: string } | null>(null);
  if (!on.length) return <p className="text-muted-foreground">No checklists to fill in</p>;
  return (
    <ul aria-label="Checklists on this visit" className="space-y-1.5">
      {on.map((checklist) => (
        <li className="flex items-center gap-2" key={checklist.id}>
          <ClipboardListIcon className="text-muted-foreground size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{checklist.name}</span>
          <span className="text-muted-foreground shrink-0 text-xs">
            {checklist.answered ?? 0} of {checklist.questions} answered
          </span>
          {inspectionId ? (
            <Button onClick={() => setFilling({ id: checklist.id, name: checklist.name })} size="sm" type="button" variant="outline">
              {checklist.answered ? 'Open' : 'Fill in'}
            </Button>
          ) : null}
        </li>
      ))}
      {inspectionId ? <ChecklistFillDialog checklist={filling} inspectionId={inspectionId} onClose={() => setFilling(null)} /> : null}
    </ul>
  );
}
