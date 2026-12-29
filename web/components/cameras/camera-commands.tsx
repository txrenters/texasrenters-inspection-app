'use client';

import type { CameraCommand, ConsoleCamera } from '@texasrenters/shared';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';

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
import { Button, buttonVariants } from '@/components/ui/button';
import { useCameraCommand } from '@/lib/cameras';
import { cn } from '@/lib/utils';

/**
 * Starting and ending a shift or a recording from the console (2026-12-30).
 *
 * Plix takes a command and the camera obeys it later, or does not. So a button
 * pressed says "asked", and the page changes only when the camera reports
 * back -- never on the strength of the click.
 */

/** Long enough for the camera to do it and the server's next read to see it. */
const ANSWER_WITHIN_MS = 3 * 60_000;

const LABELS: Record<CameraCommand, { ask: string; asked: string }> = {
  START_SHIFT: { ask: 'Start shift', asked: 'Asked to start the shift…' },
  END_SHIFT: { ask: 'End shift', asked: 'Asked to end the shift…' },
  START_RECORDING: { ask: 'Start recording', asked: 'Asked to record…' },
  STOP_RECORDING: { ask: 'Stop recording', asked: 'Asked to stop recording…' },
};

/** What can be asked of a camera as it is: a recording only runs inside a shift. */
export const commandsFor = (camera: ConsoleCamera): CameraCommand[] =>
  camera.onShift || camera.silent ? [camera.recording ? 'STOP_RECORDING' : 'START_RECORDING', 'END_SHIFT'] : ['START_SHIFT'];

const isDone = (camera: ConsoleCamera, command: CameraCommand) =>
  ({ START_SHIFT: camera.onShift, END_SHIFT: !camera.onShift && !camera.silent, START_RECORDING: camera.recording, STOP_RECORDING: !camera.recording })[command];

export interface CameraCommands {
  allowed: boolean;
  ask: (camera: ConsoleCamera, command: CameraCommand) => void;
  isAsked: (camera: ConsoleCamera, command: CameraCommand) => boolean;
  /** The question a shift's command asks first. Rendered once, by the page. */
  question: ReactNode;
}

export function useCameraCommands(allowed: boolean, now: number): CameraCommands {
  const send = useCameraCommand();
  const [asked, setAsked] = useState<Record<string, number>>({});
  const [confirming, setConfirming] = useState<{ camera: ConsoleCamera; command: 'START_SHIFT' | 'END_SHIFT' } | null>(null);
  // Apart from what is asked, so the question keeps its words while it fades out.
  const [isOpen, setIsOpen] = useState(false);

  const isAsked = (camera: ConsoleCamera, command: CameraCommand) => {
    const at = asked[`${camera.id}:${command}`];
    return at !== undefined && now - at < ANSWER_WITHIN_MS && !isDone(camera, command);
  };
  const really = (camera: ConsoleCamera, command: CameraCommand) => {
    const key = `${camera.id}:${command}`;
    setAsked((current) => ({ ...current, [key]: Date.now() }));
    send.mutate(
      { cameraId: camera.id, command },
      {
        onSuccess: () => toast.success(`${camera.personName ?? camera.name}: the camera was asked`, { description: 'This page shows it once the camera reports back.' }),
        onError: (error) => {
          setAsked((current) => Object.fromEntries(Object.entries(current).filter(([each]) => each !== key)));
          toast.error('The camera was not asked', { description: error.message });
        },
      },
    );
  };
  const ask = (camera: ConsoleCamera, command: CameraCommand) => {
    if (command === 'END_SHIFT' || command === 'START_SHIFT') {
      setConfirming({ camera, command });
      setIsOpen(true);
    } else really(camera, command);
  };

  const ending = confirming?.command === 'END_SHIFT';
  const name = confirming ? (confirming.camera.personName ?? confirming.camera.name) : '';
  const question = (
    <AlertDialog onOpenChange={setIsOpen} open={isOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{`${ending ? 'End' : 'Start'} ${name}’s shift?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {ending
              ? 'The camera is asked to stop recording and end its shift. This page shows it once the camera reports back.'
              : 'The camera is asked to start its shift, and can be watched live from then on. This page shows it once the camera reports back.'}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{ending ? 'Keep it on' : 'Leave it off'}</AlertDialogCancel>
          <AlertDialogAction
            className={ending ? cn(buttonVariants({ variant: 'outline' }), 'border-destructive dark:border-destructive text-destructive hover:text-destructive') : undefined}
            onClick={() => (confirming ? really(confirming.camera, confirming.command) : undefined)}
          >
            {confirming ? LABELS[confirming.command].ask : ''}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  return { allowed, ask, isAsked, question };
}

export const commandLabel = (commands: CameraCommands, camera: ConsoleCamera, command: CameraCommand) =>
  LABELS[command][commands.isAsked(camera, command) ? 'asked' : 'ask'];

/** "Stop recording" and "End shift", beside a person or their live view. */
export function CommandButtons({ camera, commands }: { camera: ConsoleCamera; commands: CameraCommands }) {
  if (!commands.allowed) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {commandsFor(camera).map((command) => (
        <Button disabled={commands.isAsked(camera, command)} key={command} onClick={() => commands.ask(camera, command)} size="sm" variant="outline">
          {commandLabel(commands, camera, command)}
        </Button>
      ))}
    </div>
  );
}
