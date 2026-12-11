'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { SegmentedControl } from '@/components/ui/segmented';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { fetchAreaChecklist } from '@/lib/area-checklist';
import { useAdminMutations, useAreaEvidenceSummary } from '@/lib/queries';

import { OfficePhotoUpload } from './office-photo-upload';

const WHO = [
  { value: 'technician', label: 'Ask the technician' },
  { value: 'office', label: 'Upload it myself' },
] as const;

/**
 * Ask the technician for more evidence, in one area or several at once.
 *
 * Back on the inspection page (the office, 2026-12-12: "add back the option
 * where the office should be able to request again for additional evidences
 * even if the ... inspection is completed"), for when the office reads the
 * report and something the technician should have photographed is not there.
 *
 * It went with the Finalization card on 2026-10-05 because a request then sent
 * the whole job back to the technician, which marked the Jobber visit
 * incomplete and restarted their paid time. A request no longer does that: the
 * inspection stays as it is, done, and the request reaches the technician's
 * phone on its own. The dialog says so, since that is what the office asked
 * about last time.
 *
 * Areas are tick boxes, not a one-choice list (the office, 2026-12-12, of that
 * list: "this should be checkbox so we can request as many as we need"). Every
 * ticked area gets its own request with the same words, so the technician can
 * mark each room captured on its own, and they are sent as one.
 *
 * The office can also add the photographs itself instead of asking (the
 * office, 2026-12-12: "add an option where it ask technician or office"), for
 * when it already has them; that is `OfficePhotoUpload`, chosen at the top.
 */
export function RequestEvidenceDialog({
  inspectionId,
  technicianName,
  onClose,
}: {
  inspectionId: string;
  /** Who the request reaches; null when nobody is assigned, and it then waits for whoever is. */
  technicianName: string | null;
  onClose: () => void;
}) {
  const mutations = useAdminMutations();
  const areas = useAreaEvidenceSummary(inspectionId).data?.areas ?? [];
  const [who, setWho] = useState<(typeof WHO)[number]['value']>('technician');
  const [areaIds, setAreaIds] = useState<string[]>([]);
  const [itemIds, setItemIds] = useState<string[]>([]);
  const [note, setNote] = useState('');

  // Checklist items are one area's own, so they are offered only while exactly
  // one area is ticked; several areas are each asked for as a whole.
  const selected = areaIds.length === 1 ? areas.find((area) => area.id === areaIds[0]) : undefined;
  // Checklist items are per catalog area, not per inspection area — the request
  // stores inspection-area ids, but the items hang off the catalog.
  const checklist = useQuery({
    queryKey: ['admin', 'property-area', selected?.propertyAreaId ?? '', 'checklist'],
    queryFn: ({ signal }) => fetchAreaChecklist(selected!.propertyAreaId, signal),
    enabled: Boolean(selected?.propertyAreaId),
  });
  const mutation = mutations.createEvidenceRequest;
  const noteReady = note.trim().length >= 3;

  const submit = () => {
    if (!areaIds.length || !noteReady) return;
    mutation.mutate(
      {
        id: inspectionId,
        // In the order the areas are listed, whatever order they were ticked in.
        inspectionAreaIds: areas.filter((area) => areaIds.includes(area.id)).map((area) => area.id),
        // Omitted rather than sent empty when nothing is picked — the server
        // reads an empty list as "the whole area", which is the same intent.
        ...(selected && itemIds.length ? { checklistItemIds: itemIds } : {}),
        note: note.trim(),
      },
      { onSuccess: onClose },
    );
  };

  return (
    <AlertDialog onOpenChange={(open) => (!open ? onClose() : undefined)} open>
      <AlertDialogContent className="max-h-[90dvh] overflow-y-auto">
        <AlertDialogHeader>
          <AlertDialogTitle>Request more evidence</AlertDialogTitle>
          <AlertDialogDescription>
            Tells the technician what is missing, in one area or several, or lets you add the photos
            yourself. The inspection stays done and its Jobber visit stays complete, and
            everything already recorded is kept.
          </AlertDialogDescription>
        </AlertDialogHeader>

        <SegmentedControl
          aria-label="Who adds the evidence"
          className="justify-self-start"
          onChange={setWho}
          options={WHO}
          value={who}
        />

        {who === 'office' ? (
          <OfficePhotoUpload areas={areas} inspectionId={inspectionId} onClose={onClose} />
        ) : (
          <>

        <div className="grid gap-4">
          <Field>
            <FieldLabel asChild>
              <span>Areas</span>
            </FieldLabel>
            <FieldDescription>
              {areaIds.length
                ? `${areaIds.length} area${areaIds.length === 1 ? '' : 's'} selected`
                : 'Tick every area the technician should go back to.'}
            </FieldDescription>
            <ul aria-label="Areas" className="max-h-56 overflow-y-auto rounded-md border p-1">
              {areas.map((area) => {
                const checked = areaIds.includes(area.id);
                return (
                  <li key={area.id}>
                    <label className="hover:bg-accent/50 flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm">
                      <Checkbox
                        checked={checked}
                        onCheckedChange={() => {
                          setAreaIds((current) =>
                            checked ? current.filter((id) => id !== area.id) : [...current, area.id],
                          );
                          // Items belong to the area that was open; keeping
                          // them would send ids another area's checklist does
                          // not contain.
                          setItemIds([]);
                        }}
                      />
                      {area.name}
                      {area.floorName ? ` · ${area.floorName}` : ''}
                    </label>
                  </li>
                );
              })}
            </ul>
          </Field>

          {selected ? (
            <Field>
              <FieldLabel asChild>
                <span>Checklist items (optional)</span>
              </FieldLabel>
              {/* Leaving every box clear asks for the whole area, which is how a
                  reviewer requests a re-walk rather than one detail. */}
              <FieldDescription>
                {itemIds.length
                  ? `${itemIds.length} item${itemIds.length === 1 ? '' : 's'} selected`
                  : 'Nothing selected - the request covers the whole area.'}
              </FieldDescription>
              {checklist.data?.length ? (
                <ul className="max-h-48 overflow-y-auto rounded-md border p-1">
                  {checklist.data.map((item) => {
                    const checked = itemIds.includes(item.id);
                    return (
                      <li key={item.id}>
                        <label className="hover:bg-accent/50 flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm">
                          <Checkbox
                            checked={checked}
                            onCheckedChange={() =>
                              setItemIds((current) =>
                                checked
                                  ? current.filter((id) => id !== item.id)
                                  : [...current, item.id],
                              )
                            }
                          />
                          {item.label}
                        </label>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <FieldDescription>
                  This area has no checklist configured, so the request covers the whole area.
                </FieldDescription>
              )}
            </Field>
          ) : null}

          <Field>
            <FieldLabel htmlFor="evidence-note">What is needed</FieldLabel>
            <Textarea
              id="evidence-note"
              onChange={(event) => setNote(event.target.value)}
              placeholder="e.g. Need a close-up of the water stain above the window."
              value={note}
            />
            {/* Required, and said before the button is pressed rather than as a
                400 afterwards: a request that does not say what is wrong sends
                the technician back to a finished room with nothing to act on. */}
            <FieldError>
              {note.length > 0 && !noteReady
                ? 'Describe what the technician needs to capture.'
                : null}
            </FieldError>
          </Field>

          {technicianName ? null : (
            <Alert>
              <AlertDescription>
                Nobody is assigned to this inspection. The request is kept and reaches whoever it is
                assigned to next.
              </AlertDescription>
            </Alert>
          )}

          {mutation.isError ? (
            <Alert variant="destructive">
              <AlertDescription>
                {mutation.error instanceof Error
                  ? mutation.error.message
                  : 'The request could not be sent.'}
              </AlertDescription>
            </Alert>
          ) : null}
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel onClick={onClose}>Cancel</AlertDialogCancel>
          <Button
            disabled={!areaIds.length || !noteReady || mutation.isPending}
            onClick={submit}
            type="button"
          >
            {mutation.isPending ? <Spinner /> : null}
            {mutation.isPending ? 'Sending…' : technicianName ? `Send to ${technicianName}` : 'Save request'}
          </Button>
        </AlertDialogFooter>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}
