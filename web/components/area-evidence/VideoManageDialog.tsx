'use client';

import { MAX_VIDEO_SECONDS } from '@texasrenters/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';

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
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { OFFICE_VIDEO_ACCEPT, officeVideoProblem, sendVideo, videoDuration } from '@/lib/office-video-upload';
import { keys, useAdminMutations } from '@/lib/queries';

/**
 * The office removes a room's video from a job, or uploads another in its
 * place (2026-12-15: "remove and replace photos or videos on the job reports").
 *
 * Nothing is deleted: the video and what the AI made of it are kept, and the
 * history records who did it and why. A replacement goes from this browser
 * straight to the video service, and the AI goes through it as it does a
 * technician's; the old video stays on the room until the new one is ready.
 */
export function VideoManageDialog({
  inspectionId,
  areaId,
  video,
  mode,
  onCancel,
  onDone,
}: {
  inspectionId: string;
  areaId: string;
  video: { id: string; title: string };
  mode: 'remove' | 'replace';
  onCancel: () => void;
  onDone: () => void;
}) {
  const client = useQueryClient();
  const mutations = useAdminMutations();
  const [reason, setReason] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [seconds, setSeconds] = useState<number | null>(null);
  const [sent, setSent] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = useRef<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  const reasonReady = reason.trim().length >= 3;
  const problem = file ? officeVideoProblem(file, MAX_VIDEO_SECONDS, seconds) : null;
  const busy = mutations.removeVideo.isPending || mutations.replaceVideoSession.isPending || sent !== null;
  const ready = reasonReady && (mode === 'remove' || (file !== null && seconds !== null && !problem));

  const choose = async (chosen: File | null) => {
    setFile(chosen);
    setSeconds(null);
    setError(null);
    key.current = null;
    if (!chosen) return;
    const length = await videoDuration(chosen);
    if (length === null) setError('This browser could not read how long that video runs. Choose an MP4 or MOV.');
    setSeconds(length);
  };

  const replace = async () => {
    key.current ??= crypto.randomUUID();
    const session = await mutations.replaceVideoSession.mutateAsync({
      id: inspectionId,
      videoId: video.id,
      reason: reason.trim(),
      filename: file!.name,
      mimeType: file!.type,
      fileSize: file!.size,
      durationSeconds: Math.max(1, Math.round(seconds!)),
      idempotencyKey: key.current,
    });
    if (!session.uploaded && session.uploadUrl) {
      abort.current = new AbortController();
      setSent(0);
      await sendVideo(session.uploadUrl, file!, setSent, abort.current.signal);
    }
    void client.invalidateQueries({ queryKey: keys.areaEvidence(inspectionId, areaId) });
    void client.invalidateQueries({ queryKey: keys.areaEvidenceSummary(inspectionId) });
  };

  const submit = async () => {
    if (!ready || busy) return;
    setError(null);
    try {
      if (mode === 'remove')
        await mutations.removeVideo.mutateAsync({ id: inspectionId, areaId, videoId: video.id, reason: reason.trim() });
      else await replace();
      onDone();
    } catch (failure) {
      if (failure instanceof DOMException && failure.name === 'AbortError') return;
      setError(failure instanceof Error ? failure.message : 'That could not be done.');
    } finally {
      setSent(null);
      abort.current = null;
    }
  };

  const cancel = () => {
    abort.current?.abort();
    onCancel();
  };

  return (
    <AlertDialog onOpenChange={(open) => (!open ? cancel() : undefined)} open>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{mode === 'remove' ? 'Remove this video' : 'Replace this video'}</AlertDialogTitle>
          <AlertDialogDescription>
            {mode === 'remove'
              ? `“${video.title}” leaves the job and its reports. Its AI findings nobody has reviewed are rejected, and the stills cut from it come off unless an approved finding uses them.`
              : `Another video takes the place of “${video.title}” in this room. The AI reviews it as it does a technician's, which takes a few minutes; the current video stays until the new one is ready, then comes off.`}{' '}
            The original video is kept, and the inspection’s history records who did this and why.
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="grid gap-4">
          {mode === 'replace' ? (
            <Field>
              <FieldLabel htmlFor="video-replacement">New video</FieldLabel>
              <Input
                accept={OFFICE_VIDEO_ACCEPT}
                disabled={busy}
                id="video-replacement"
                onChange={(event) => void choose(event.target.files?.[0] ?? null)}
                type="file"
              />
              <FieldDescription>MP4 or MOV, up to 2 GB and {Math.round(MAX_VIDEO_SECONDS / 60)} minutes.</FieldDescription>
              <FieldError>{problem}</FieldError>
            </Field>
          ) : null}

          <Field>
            <FieldLabel htmlFor="video-reason">Reason</FieldLabel>
            <Textarea
              disabled={busy}
              id="video-reason"
              onChange={(event) => setReason(event.target.value)}
              placeholder={mode === 'remove' ? 'e.g. Recorded in the wrong unit.' : 'e.g. The first take has no sound.'}
              value={reason}
            />
            <FieldError>{reason.length > 0 && !reasonReady ? 'Say why, in a few words.' : null}</FieldError>
          </Field>

          {sent !== null && file ? (
            <div className="grid gap-1.5">
              <Progress value={(sent / file.size) * 100} />
              <p className="text-muted-foreground text-xs tabular-nums">
                Sending {Math.round((sent / file.size) * 100)}% — keep this window open.
              </p>
            </div>
          ) : null}

          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel onClick={cancel}>Cancel</AlertDialogCancel>
          <Button
            disabled={!ready || busy}
            onClick={() => void submit()}
            type="button"
            variant={mode === 'remove' ? 'destructive' : 'default'}
          >
            {busy ? <Spinner /> : null}
            {mode === 'remove' ? 'Remove video' : 'Replace video'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
