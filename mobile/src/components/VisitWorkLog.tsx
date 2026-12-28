import { VISIT_PHOTO_STAGE_LABEL, resolveApiUrl, type VisitChecklistFill, type VisitNoteEntry, type VisitNotePhoto } from '@texasrenters/shared';
import { CameraIcon, CheckCircle2Icon, ChevronRightIcon, ClipboardListIcon, PencilIcon } from 'lucide-react-native';
import { useState } from 'react';
import { Image, Pressable, Text, View } from 'react-native';

import { DraftPhotoRow } from '@/src/components/VisitEntrySheet';
import { Button } from '@/src/components/ui';
import { environment } from '@/src/config/environment';
import type { UnsentEntry } from '@/src/features/visit-work';
import { registerIcons } from '@/src/lib/icons';
import { checklistProgress, entryTime } from '@/src/utils/visit-work';

registerIcons(CameraIcon, CheckCircle2Icon, ChevronRightIcon, ClipboardListIcon, PencilIcon);

/** One photograph the office already has, read from this app's own storage. */
function SentPhoto({ inspectionId, photo, headers }: { inspectionId: string; photo: VisitNotePhoto; headers: Record<string, string> | null }) {
  const [failed, setFailed] = useState(false);
  const baseUrl = environment.apiBaseUrls[0] ?? environment.apiBaseUrl;
  const shown = baseUrl && headers && !failed;
  return (
    <View
      accessibilityLabel={`${VISIT_PHOTO_STAGE_LABEL[photo.stage]} photo, sent`}
      accessibilityRole="image"
      accessible
      className="h-20 w-20 items-center justify-center overflow-hidden rounded-xl bg-muted"
    >
      {shown ? (
        <Image
          className="h-20 w-20"
          onError={() => setFailed(true)}
          resizeMode="cover"
          source={{
            uri: resolveApiUrl(
              baseUrl,
              `/api/v1/technician/inspections/${encodeURIComponent(inspectionId)}/visit-photos/${encodeURIComponent(photo.id)}/content`,
            ),
            headers,
          }}
        />
      ) : (
        // Sent and kept, whether or not it can be drawn here: with no signal, or in the demo.
        <CheckCircle2Icon size={22} className="text-chart-3" />
      )}
      <View className="absolute bottom-0 left-0 right-0 bg-black/55 px-1 py-0.5">
        <Text className="text-center text-[10px] font-semibold text-white">{VISIT_PHOTO_STAGE_LABEL[photo.stage]}</Text>
      </View>
    </View>
  );
}

/** The visit's checklists, each with how far it is filled in; a press opens it. */
export function VisitChecklistCards({ checklists, onOpen }: { checklists: readonly VisitChecklistFill[]; onOpen: (fill: VisitChecklistFill) => void }) {
  if (!checklists.length) return <Text className="text-sm text-muted-foreground">The office put no checklist on this visit.</Text>;
  return (
    <View className="gap-2">
      {checklists.map((fill) => {
        const { answered, total } = checklistProgress(fill);
        const done = total > 0 && answered >= total;
        return (
          <Pressable
            accessibilityHint="Opens the checklist"
            accessibilityLabel={`${fill.checklist.name}, ${answered} of ${total} answered`}
            accessibilityRole="button"
            className="min-h-14 flex-row items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 active:opacity-70"
            key={fill.checklist.id}
            onPress={() => onOpen(fill)}
          >
            <ClipboardListIcon size={20} className={done ? 'text-chart-3' : 'text-muted-foreground'} />
            <View className="min-w-0 flex-1">
              <Text className="text-sm font-semibold text-foreground">{fill.checklist.name}</Text>
              <Text className="text-xs text-muted-foreground">
                {answered} of {total} answered
              </Text>
            </View>
            <ChevronRightIcon size={18} className="text-muted-foreground" />
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * What has been written and photographed on a work order's visit (the office,
 * 2026-12-28), oldest first, as Jobber lists a visit's notes: each entry with
 * its time, its words and its own photographs.
 *
 * While the visit runs, Add note and Add photo sit above it, and an entry that
 * could not be sent is listed first with why, Try again and Discard: it is
 * still on the phone, and sending it again keeps nothing twice.
 */
export function VisitWorkLog({
  inspectionId,
  notes,
  unsent,
  sending,
  headers,
  running,
  failed,
  onAddNote,
  onAddPhoto,
  onRetry,
  onDiscard,
}: {
  inspectionId: string;
  notes: readonly VisitNoteEntry[];
  unsent: readonly UnsentEntry[];
  /** The id of the entry being sent now. */
  sending: string | null;
  headers: Record<string, string> | null;
  running: boolean;
  /** The visit's notes could not be read. */
  failed: boolean;
  onAddNote: () => void;
  onAddPhoto: () => void;
  onRetry: (entry: UnsentEntry) => void;
  onDiscard: (entry: UnsentEntry) => void;
}) {
  return (
    <View className="gap-4">
      {running ? (
        <View className="flex-row gap-2">
          <Button
            className="flex-1"
            disabled={sending !== null}
            icon={<PencilIcon size={16} className="text-foreground" />}
            label="Add note"
            onPress={onAddNote}
            variant="secondary"
          />
          <Button
            className="flex-1"
            disabled={sending !== null}
            icon={<CameraIcon size={16} className="text-foreground" />}
            label="Add photo"
            onPress={onAddPhoto}
            variant="secondary"
          />
        </View>
      ) : null}

      {unsent.map((entry) => {
        const busy = sending === entry.draft.id;
        return (
          <View className="gap-2 rounded-xl border border-destructive/40 bg-destructive/5 p-3" key={entry.draft.id}>
            <Text accessibilityRole="alert" className="text-xs font-semibold uppercase tracking-wide text-destructive">
              Not sent
            </Text>
            {entry.draft.text ? <Text className="text-sm leading-relaxed text-foreground">{entry.draft.text}</Text> : null}
            <DraftPhotoRow photos={entry.draft.photos} />
            <Text className="text-xs text-muted-foreground">{entry.problem}</Text>
            <View className="flex-row gap-2">
              <Button busy={busy} busyLabel="Sending…" className="flex-1" disabled={sending !== null && !busy} label="Try again" onPress={() => onRetry(entry)} />
              <Button className="flex-1" disabled={sending !== null} label="Discard" onPress={() => onDiscard(entry)} variant="secondary" />
            </View>
          </View>
        );
      })}

      {sending && !unsent.some((entry) => entry.draft.id === sending) ? <Text className="text-sm text-muted-foreground">Sending…</Text> : null}

      {notes.length ? (
        notes.map((note) => (
          <View className="gap-2 border-l-2 border-border pl-3" key={note.id}>
            <Text className="text-xs text-muted-foreground">
              {entryTime(note.createdAt)}
              {note.by ? ` · ${note.by}` : ''}
            </Text>
            {note.text ? (
              <Text className="text-sm leading-relaxed text-foreground" selectable>
                {note.text}
              </Text>
            ) : null}
            {note.photos.length ? (
              <View className="flex-row flex-wrap gap-2">
                {note.photos.map((photo) => (
                  <SentPhoto headers={headers} inspectionId={inspectionId} key={photo.id} photo={photo} />
                ))}
              </View>
            ) : null}
          </View>
        ))
      ) : failed ? (
        <Text className="text-sm text-muted-foreground">The visit’s notes could not be read. Pull down to try again.</Text>
      ) : !unsent.length && !sending ? (
        <Text className="text-sm text-muted-foreground">
          {running ? 'Nothing added yet. Notes and photos you add are sent to the office as you go.' : 'No notes or photos were added on this visit.'}
        </Text>
      ) : null}
    </View>
  );
}
