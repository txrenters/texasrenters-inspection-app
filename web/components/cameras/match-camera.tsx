'use client';

import type { CameraToMatch, ConsoleCamera } from '@texasrenters/shared';
import { useId, useState } from 'react';
import { toast } from 'sonner';

import { Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useCameraMatching, useMatchCamera } from '@/lib/cameras';

/**
 * Saying which technician a name in Plix is (2026-12-30). The server knows by
 * itself when the names are the same; anything less certain is asked once, with
 * the one technician it could be already chosen and nothing done until
 * somebody presses Match.
 */

const heldBy = (each: Pick<CameraToMatch, 'cameraName' | 'personName'>) => (each.personName ? `${each.cameraName}, held by “${each.personName}” in Plix` : `${each.cameraName}, with nobody named on it in Plix`);

function MatchForm({
  holderKey,
  cameraName,
  technicians,
  suggested,
  onDone,
}: {
  holderKey: string;
  cameraName: string;
  technicians: { id: string; name: string }[];
  suggested: string | null;
  onDone?: () => void;
}) {
  const id = useId();
  const match = useMatchCamera();
  const [technicianId, setTechnicianId] = useState(suggested ?? '');
  const save = () =>
    match.mutate(
      { holderKey, technicianId },
      {
        onSuccess: () => {
          toast.success(`Matched to ${technicians.find((each) => each.id === technicianId)?.name ?? 'the technician'}`);
          onDone?.();
        },
        onError: (error) => toast.error('That could not be saved', { description: error.message }),
      },
    );
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Label htmlFor={id}>Technician</Label>
      <Select onValueChange={setTechnicianId} value={technicianId}>
        <SelectTrigger aria-label={`Technician for ${cameraName}`} className="min-w-56" id={id}>
          <SelectValue placeholder="Choose somebody" />
        </SelectTrigger>
        <SelectContent>
          {technicians.map((technician) => (
            <SelectItem key={technician.id} value={technician.id}>
              {technician.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button disabled={!technicianId || match.isPending} onClick={save} variant="brand">
        Match
      </Button>
    </div>
  );
}

/** "Camera to match", above the hours it would add to. Nothing at all once everybody is known. */
export function CamerasToMatch() {
  const matching = useCameraMatching();
  const { toMatch = [], technicians = [] } = matching.data ?? {};
  if (!toMatch.length) return null;
  return (
    <Panel count={`${toMatch.length} left`} countTone="warning" title={toMatch.length === 1 ? 'Camera to match' : 'Cameras to match'}>
      <ul className="divide-y">
        {toMatch.map((each) => (
          <li className="flex flex-wrap items-center gap-x-5 gap-y-3 px-4 py-3.5" key={each.holderKey}>
            <div className="min-w-0 flex-[1_1_16rem]">
              <p className="text-heading text-sm font-semibold">{heldBy(each)}</p>
              <p className="text-muted-foreground text-[13px]">Its hours show here once you say who that is. You choose once.</p>
            </div>
            <MatchForm cameraName={each.cameraName} holderKey={each.holderKey} suggested={each.suggestedTechnicianId} technicians={technicians} />
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/** The same question about one camera, from its row: also the way back from a wrong answer. */
export function MatchDialog({ camera, onClose }: { camera: ConsoleCamera; onClose: () => void }) {
  const matching = useCameraMatching();
  const asked = matching.data?.toMatch.find((each) => each.holderKey === camera.holderKey);
  return (
    <Dialog onOpenChange={(open) => (open ? undefined : onClose())} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Whose camera is {camera.name}?</DialogTitle>
          <DialogDescription>
            {camera.holderKey.startsWith('person:')
              ? 'Every camera Plix puts under this name shows as this technician, and its hours go beside their timesheet.'
              : 'Plix names nobody on this camera. It shows as this technician until Plix does.'}
          </DialogDescription>
        </DialogHeader>
        {matching.data ? (
          <MatchForm cameraName={camera.name} holderKey={camera.holderKey} onDone={onClose} suggested={camera.technicianId ?? asked?.suggestedTechnicianId ?? null} technicians={matching.data.technicians} />
        ) : (
          <p className="text-muted-foreground text-sm">{matching.isError ? matching.error.message : 'Loading the technicians…'}</p>
        )}
      </DialogContent>
    </Dialog>
  );
}
