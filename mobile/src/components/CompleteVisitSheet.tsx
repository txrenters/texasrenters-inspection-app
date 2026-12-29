import { MAX_VISIT_NOTE } from '@texasrenters/shared';
import { CameraIcon } from 'lucide-react-native';
import { ScrollView, Text, TextInput, View } from 'react-native';

import { BottomSheet } from '@/src/components/BottomSheet';
import { DraftPhotoRow } from '@/src/components/VisitEntrySheet';
import { ItemsUsed } from '@/src/components/ItemsUsed';
import { Button } from '@/src/components/ui';
import { registerIcons } from '@/src/lib/icons';
import { useThemeColors } from '@/src/lib/theme-colors';
import { completeBlocker, type DraftPhoto } from '@/src/utils/visit-work';

registerIcons(CameraIcon);

/**
 * A work order's last step: Complete visit, confirmed (the office, 2026-12-21:
 * "instead of done change it to complete visit").
 *
 * It asks for photographs of the finished work and a closing note (2026-12-28:
 * "add a photo for after job, and notes when he wants to end the job"), and
 * for the items used (2026-12-29: "add in completing visit to select what item
 * they used, if not in truck, make them input it manual type").
 *
 * **One after photo is required** (the office, 2026-12-29: "after photo is
 * required and items are optional"): Complete visit cannot be pressed without
 * one, sent already or taken here. Nothing else is -- not the items, not the
 * note, and not a checklist ("is the checklists required?" -- no): the sheet
 * says what is missing there, and Complete visit goes through all the same.
 */
export function CompleteVisitSheet({
  visible,
  busy = false,
  took,
  note,
  after,
  items,
  reminders = [],
  error,
  onClose,
  onComplete,
}: {
  visible: boolean;
  busy?: boolean;
  /** "42 min". */
  took: string;
  note: { draft: string; onChange: (next: string) => void };
  /** The photographs of the finished work: those sent already, those taken here, and the camera. Absent where the visit keeps none. */
  after?: {
    sent: number;
    taken: readonly DraftPhoto[];
    room: number;
    opening: boolean;
    onTake: () => void;
    onRemove: (key: string) => void;
  };
  /**
   * The items used, optional, counted and typed on this sheet: from the truck, or written by hand. `onOpen`
   * goes to the job's Materials screen, for scanning a label or putting something back. Absent where the
   * visit keeps none.
   */
  items?: { inspectionId: string; onOpen: () => void };
  /** What the office asked for that is not there. Said, never enforced. */
  reminders?: readonly string[];
  /** Why the last try did not go through. */
  error?: string | null;
  onClose: () => void;
  onComplete: () => void;
}) {
  const theme = useThemeColors();
  const none = after ? after.sent + after.taken.length === 0 : false;
  const blocker = completeBlocker(after ? { sent: after.sent, taken: after.taken.length } : null);
  return (
    <BottomSheet accessibilityRole="alert" className="max-h-[92%]" onClose={onClose} visible={visible}>
      <ScrollView contentContainerStyle={{ gap: 16 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <View className="gap-1">
          <Text className="text-lg font-bold text-foreground">Complete this visit?</Text>
          <Text className="text-sm text-muted-foreground">Took {took}. It goes to the office as done.</Text>
        </View>

        {after ? (
          <View className="gap-2">
            <Text className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">After photos · required</Text>
            {after.sent ? (
              <Text className="text-sm text-foreground">
                {after.sent} after photo{after.sent === 1 ? '' : 's'} already sent.
              </Text>
            ) : null}
            <DraftPhotoRow onRemove={busy ? undefined : after.onRemove} photos={after.taken} />
            <Button
              busy={after.opening}
              busyLabel="Opening the camera…"
              disabled={busy || after.taken.length >= after.room}
              icon={<CameraIcon size={16} className="text-foreground" />}
              label="Take after photo"
              onPress={after.onTake}
              variant="secondary"
            />
            <Text className={`text-xs ${none ? 'font-semibold text-destructive' : 'text-muted-foreground'}`}>
              {none ? 'No after photo yet. At least one is needed to complete the visit.' : 'Sent when you press Complete visit.'}
            </Text>
          </View>
        ) : null}

        {/* What was used, counted and typed right here (2026-12-29: "instead of opening to new page can we just put it there?"). */}
        {items ? <ItemsUsed disabled={busy} inspectionId={items.inspectionId} onOpenMaterials={items.onOpen} /> : null}

        <View className="gap-1">
          <Text className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground" nativeID="visit-note">
            Closing note for the office
          </Text>
          <TextInput
            accessibilityLabel="Closing note for the office, optional"
            accessibilityLabelledBy="visit-note"
            className="min-h-24 rounded-xl border border-border bg-background px-4 py-3 text-foreground"
            maxLength={MAX_VISIT_NOTE}
            multiline
            onChangeText={note.onChange}
            placeholder="What was done, and anything still needed…"
            placeholderTextColor={theme.mutedForeground}
            textAlignVertical="top"
            value={note.draft}
          />
          <Text className="text-xs text-muted-foreground">Optional.</Text>
        </View>

        {reminders.length ? (
          <View className="gap-1 rounded-xl border border-chart-4/30 bg-chart-4/10 p-3">
            <Text className="text-xs font-semibold uppercase tracking-wide text-chart-4">Not answered on the checklist</Text>
            {reminders.slice(0, 6).map((reminder, index) => (
              <Text className="text-sm text-foreground" key={`${index}-${reminder}`}>
                • {reminder}
              </Text>
            ))}
            {reminders.length > 6 ? <Text className="text-sm text-foreground">and {reminders.length - 6} more</Text> : null}
            <Text className="text-xs text-muted-foreground">You can still complete the visit.</Text>
          </View>
        ) : null}

        {error ? (
          <Text accessibilityRole="alert" className="text-sm text-destructive">
            {error}
          </Text>
        ) : null}

        <View className="gap-3">
          <Button busy={busy} busyLabel="Completing…" disabled={Boolean(blocker)} label="Complete visit" onPress={onComplete} />
          {blocker ? <Text className="text-center text-xs text-muted-foreground">{blocker}</Text> : null}
          <Button disabled={busy} label="Keep working" onPress={onClose} variant="secondary" />
        </View>
      </ScrollView>
    </BottomSheet>
  );
}
