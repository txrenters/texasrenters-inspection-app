import type { OfficeJobNote } from '@texasrenters/shared';
import { PaperclipIcon } from 'lucide-react-native';
import { Text, View } from 'react-native';

import { Card } from '@/src/components/ui';
import { registerIcons } from '@/src/lib/icons';
import { officeNoteByline, officeNoteFiles } from '@/src/utils/office-notes';

registerIcons(PaperclipIcon);

/**
 * The office's notes on the visit's job, for the technician on it (the office,
 * 2026-12-29: "when office input a note ... i think the app should able to see
 * it"). Every note on the job, newest first, read-only: who, when and the
 * words. A note's files stay with the office and are only counted.
 *
 * Only ever given notes of a visit assigned to this technician: the API sends
 * nothing else.
 */
export function OfficeNotesList({ notes }: { notes: readonly OfficeJobNote[] }) {
  return (
    <View className="gap-3">
      {notes.map((note) => {
        const files = officeNoteFiles(note.files);
        return (
          <View key={note.id} className="gap-1.5 rounded-xl bg-muted p-3">
            <Text className="text-xs font-semibold text-muted-foreground">{officeNoteByline(note)}</Text>
            <Text selectable className="text-sm leading-relaxed text-foreground">
              {note.text}
            </Text>
            {files ? (
              <View className="flex-row items-center gap-1.5">
                <PaperclipIcon size={12} className="text-muted-foreground" />
                <Text className="text-xs text-muted-foreground">{files}</Text>
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

/** The same as a card of its own, on an inspection's screen. Nothing when the office has written none. */
export function OfficeNotesCard({ notes, className = '' }: { notes: readonly OfficeJobNote[]; className?: string }) {
  if (!notes.length) return null;
  return (
    <Card className={`gap-3 ${className}`}>
      <Text className="text-base font-semibold text-foreground">Office notes</Text>
      <OfficeNotesList notes={notes} />
    </Card>
  );
}
