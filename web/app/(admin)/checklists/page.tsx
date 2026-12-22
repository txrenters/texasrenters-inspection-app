'use client';

import { checklistQuestionCount, type Checklist, type ChecklistInput } from '@texasrenters/shared';
import { ArrowDownAZIcon, ArrowUpAZIcon, ClipboardListIcon, EllipsisIcon, SearchIcon } from 'lucide-react';
import { useState } from 'react';

import { ChecklistEditorDialog } from '@/components/checklists/checklist-editor';
import { PageHeader } from '@/components/page-header';
import { EmptyState, ErrorState, PageSkeleton } from '@/components/states';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableHeader } from '@/components/ui/table';
import { usePermissions } from '@/lib/auth';
import { useChecklistMutations, useChecklists } from '@/lib/checklists';

/**
 * Jobber's Settings > Checklists (the office, 2026-12-22, with that page on
 * screen: "can we have this feature in our app?"): the search, the list by
 * name with what each attaches to by itself, "New Checklist", and Edit and
 * Delete behind a row's dots. The list is small -- an account holds a hundred
 * -- so it is read once and searched and ordered here.
 */
export default function ChecklistsPage() {
  const canManage = usePermissions().has('inspections:manage');
  const checklists = useChecklists();
  const { create, update, remove } = useChecklistMutations();
  const [search, setSearch] = useState('');
  const [descending, setDescending] = useState(false);
  /** The editor: a checklist being changed, 'new', or shut. */
  const [editing, setEditing] = useState<Checklist | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Checklist | null>(null);

  if (checklists.isLoading) return <PageSkeleton />;
  if (checklists.isError || !checklists.data) return <ErrorState error={checklists.error} retry={() => void checklists.refetch()} />;

  const words = search.trim().toLowerCase();
  const shown = checklists.data
    .filter((checklist) => !words || checklist.name.toLowerCase().includes(words))
    .sort((one, other) => (descending ? -1 : 1) * one.name.localeCompare(other.name));
  const saving = create.isPending || update.isPending;
  const refused = create.error ?? update.error;

  const save = (input: ChecklistInput) => {
    const done = { onSuccess: () => setEditing(null) };
    if (editing === 'new') create.mutate(input, done);
    else if (editing) update.mutate({ id: editing.id, input }, done);
  };
  const openEditor = (target: Checklist | 'new') => {
    create.reset();
    update.reset();
    setEditing(target);
  };

  return (
    <div className="space-y-4">
      <PageHeader
        actions={canManage ? <Button onClick={() => openEditor('new')}>New Checklist</Button> : null}
        description="Checklists are attached to visits made in this app: by hand in Edit visit, or to every new job when Auto attach is on."
        title="Checklists"
      />
      <div className="relative w-64 max-w-full">
        <SearchIcon className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
        <Input aria-label="Search checklists" className="pl-8" onChange={(event) => setSearch(event.target.value)} placeholder="Search checklists..." value={search} />
      </div>
      {remove.isError ? (
        <p className="text-destructive text-sm" role="alert">
          {remove.error instanceof Error ? remove.error.message : 'The checklist could not be deleted.'}
        </p>
      ) : null}
      {checklists.data.length === 0 ? (
        <EmptyState
          description={canManage ? 'Make the first one with New Checklist.' : 'Nobody has made one yet.'}
          icon={ClipboardListIcon}
          title="No checklists yet"
        />
      ) : (
        <div className="bg-card overflow-hidden rounded-xl border">
          <Table aria-label="Checklists">
            <TableHeader>
              <tr className="text-muted-foreground border-b text-left">
                <th className="px-4 py-2 font-medium" scope="col">
                  <button className="hover:text-heading flex items-center gap-1" onClick={() => setDescending((before) => !before)} type="button">
                    Name
                    {descending ? <ArrowUpAZIcon className="size-3.5" /> : <ArrowDownAZIcon className="size-3.5" />}
                  </button>
                </th>
                <th className="px-4 py-2 font-medium" scope="col">
                  Questions
                </th>
                <th className="px-4 py-2 font-medium" scope="col">
                  Auto attach
                </th>
                <th className="w-12 px-4 py-2" scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </TableHeader>
            <TableBody className="divide-y">
              {shown.map((checklist) => (
                <tr key={checklist.id}>
                  <th className="px-4 py-3 text-left" scope="row">
                    {canManage ? (
                      <button className="text-heading font-semibold hover:underline" onClick={() => openEditor(checklist)} type="button">
                        {checklist.name}
                      </button>
                    ) : (
                      <span className="text-heading font-semibold">{checklist.name}</span>
                    )}
                  </th>
                  <td className="text-muted-foreground px-4 py-3 tabular-nums">{checklistQuestionCount(checklist.items)}</td>
                  <td className="px-4 py-3">
                    {checklist.autoAttachJobs ? (
                      <span className="bg-success/15 text-success rounded-full px-2 py-0.5 text-xs font-medium">Jobs</span>
                    ) : null}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {canManage ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button aria-label={`More actions for ${checklist.name}`} size="icon" variant="ghost">
                            <EllipsisIcon className="size-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => openEditor(checklist)}>Edit</DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => setDeleting(checklist)} variant="destructive">
                            Delete
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : null}
                  </td>
                </tr>
              ))}
              {shown.length === 0 ? (
                <tr>
                  <td className="text-muted-foreground px-4 py-6 text-center" colSpan={4}>
                    No checklist by that name.
                  </td>
                </tr>
              ) : null}
            </TableBody>
          </Table>
        </div>
      )}

      <ChecklistEditorDialog
        checklist={editing === 'new' ? null : editing}
        failure={refused instanceof Error ? refused.message : refused ? 'The checklist could not be saved.' : null}
        onOpenChange={(open) => (open ? undefined : setEditing(null))}
        onSave={save}
        open={editing !== null}
        saving={saving}
      />
      <AlertDialog onOpenChange={(open) => (open ? undefined : setDeleting(null))} open={deleting !== null}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleting?.name}?</AlertDialogTitle>
            <AlertDialogDescription>It is deleted for good and comes off every visit it is on. This cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deleting) remove.mutate(deleting.id);
                setDeleting(null);
              }}
            >
              Delete the checklist
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
