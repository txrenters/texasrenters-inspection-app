'use client';

import { PencilIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { usePermissions } from '@/lib/auth';

import { PhotoManageDialog } from './PhotoManageDialog';

/**
 * A photograph with a pencil on its corner: Replace, and Remove where removing
 * is allowed (the office, 2026-12-15: "add the edit icon or pencil icon beside
 * the actual item"). Until then both sat in the full-screen viewer's menu,
 * where nobody found them.
 *
 * Only for whoever may edit inspections; anyone else sees the photograph alone.
 */
export function PhotoEditButton({
  inspectionId,
  areaId,
  photo,
  allowRemove = true,
  children,
}: {
  inspectionId: string;
  areaId?: string;
  photo: { id: string; title: string };
  /** A job's service photograph answers its checklist: replaced, never removed. */
  allowRemove?: boolean;
  /** The thumbnail. */
  children: ReactNode;
}) {
  const canEdit = usePermissions().has('inspections:manage');
  const [mode, setMode] = useState<'remove' | 'replace' | null>(null);
  if (!canEdit) return <>{children}</>;
  return (
    <div className="relative">
      {children}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            aria-label={`Edit photo: ${photo.title}`}
            className="bg-background/90 hover:bg-background absolute top-1.5 right-1.5 size-7 rounded-full shadow-sm"
            size="icon"
            type="button"
            variant="outline"
          >
            <PencilIcon className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setMode('replace')}>Replace photo</DropdownMenuItem>
          {allowRemove ? (
            <DropdownMenuItem onSelect={() => setMode('remove')} variant="destructive">
              Remove photo
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {mode ? (
        <PhotoManageDialog
          areaId={areaId}
          inspectionId={inspectionId}
          mode={mode}
          onCancel={() => setMode(null)}
          onDone={() => setMode(null)}
          photo={photo}
        />
      ) : null}
    </div>
  );
}
