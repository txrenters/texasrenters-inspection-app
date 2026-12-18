'use client';

import { useMemo } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { formatDate } from '@/lib/format';
import type { GroupTemplateSummary } from '@/lib/planning-queries';

const count = (value: number, one: string, many: string) => `${value.toLocaleString()} ${value === 1 ? one : many}`;

/**
 * The group templates put away, and the way to bring one back (the office,
 * 2026-12-19: "there's no archive where we can see the archive ones"). Archiving
 * always kept them, but nothing in the console listed them.
 */
export function ArchivedTemplatesDialog({
  open,
  onOpenChange,
  templates,
  pendingId,
  onUnarchive,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templates: readonly GroupTemplateSummary[];
  /** The one being brought back now. */
  pendingId: string | null;
  onUnarchive: (id: string) => void;
}) {
  /** The one archived last first: the one somebody most likely wants back. */
  const newestFirst = useMemo(
    () => [...templates].sort((left, right) => (right.archivedAt ?? '').localeCompare(left.archivedAt ?? '')),
    [templates],
  );

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Archived templates</DialogTitle>
          <DialogDescription>
            Kept with every group as it was. Unarchive one to open it here and choose it for a quarter again.
          </DialogDescription>
        </DialogHeader>
        {newestFirst.length ? (
          <ul className="max-h-[60vh] divide-y overflow-y-auto rounded-lg border">
            {newestFirst.map((template) => (
              <li className="flex items-center gap-3 px-3 py-2.5" key={template.id}>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium" title={template.name}>
                    {template.name}
                  </p>
                  <p className="text-muted-foreground text-xs">
                    {count(template.groupCount, 'group', 'groups')} &middot;{' '}
                    {count(template.propertyCount, 'property', 'properties')} &middot; archived{' '}
                    {formatDate(template.archivedAt)}
                  </p>
                </div>
                <Button
                  aria-label={`Unarchive ${template.name}`}
                  disabled={pendingId !== null}
                  onClick={() => onUnarchive(template.id)}
                  size="sm"
                  variant="outline"
                >
                  {pendingId === template.id ? <Spinner /> : null}
                  Unarchive
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground text-sm">No template is archived.</p>
        )}
      </DialogContent>
    </Dialog>
  );
}
