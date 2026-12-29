import { MAX_VISIT_NOTE } from '@texasrenters/shared';
import { CameraIcon, ChevronRightIcon } from 'lucide-react-native';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';

import { BottomSheet } from '@/src/components/BottomSheet';
import { DraftPhotoRow } from '@/src/components/VisitEntrySheet';
import { Button } from '@/src/components/ui';
import { useJobStock, useJobStockLocal } from '@/src/features/queries';
import { registerIcons } from '@/src/lib/icons';
import { useThemeColors } from '@/src/lib/theme-colors';
import { materialsLine, showsMaterials, takenForJob, unrecorded } from '@/src/utils/job-stock';
import { completeBlocker, type DraftPhoto } from '@/src/utils/visit-work';

registerIcons(CameraIcon, ChevronRightIcon);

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
   * The items used, optional: what was taken from the truck for the job, with the way to its Materials screen,
   * and a box for what was not on the truck. Absent where the visit keeps none.
   */
  items?: { inspectionId: string; typed: string; onType: (next: string) => void; onPickFromTruck: () => void };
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

        {items ? <ItemsUsed busy={busy} items={items} /> : null}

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

/**
 * The items used on the visit, optional (the office, 2026-12-29).
 *
 * From the truck: the job's Materials screen, where an item is picked and
 * counted off the truck -- shown only where the office keeps a truck this
 * technician may use, or something is recorded for the job already. Not on
 * the truck: typed here, a line an item, and sent to the office as a note of
 * the visit when Complete visit is pressed.
 *
 * The same two small reads the job's Materials row makes, kept with the job's
 * data; nothing is asked for on a timer, and no billed provider is called.
 */
function ItemsUsed({
  items,
  busy,
}: {
  items: { inspectionId: string; typed: string; onType: (next: string) => void; onPickFromTruck: () => void };
  busy: boolean;
}) {
  const theme = useThemeColors();
  const stock = useJobStock(items.inspectionId);
  const local = useJobStockLocal(items.inspectionId);
  // A slip the server already has is counted there, not again as waiting.
  const pending = unrecorded(local.data?.pending ?? [], stock.data?.slips ?? []);
  const truck = showsMaterials(stock.data, pending, local.data?.refused ?? []);
  return (
    <View className="gap-2">
      <Text className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground" nativeID="visit-items">
        Items used · optional
      </Text>
      {truck ? (
        <Pressable
          accessibilityHint="Opens the truck's items, to pick what was used on this job"
          accessibilityRole="button"
          className="flex-row items-center gap-3 rounded-xl border border-border bg-background px-4 py-3 active:opacity-60"
          disabled={busy}
          onPress={items.onPickFromTruck}
        >
          <View className="flex-1 gap-0.5">
            <Text className="text-sm font-semibold text-foreground">Select from the truck</Text>
            <Text className="text-xs text-muted-foreground">{materialsLine(takenForJob(stock.data?.taken ?? [], pending), pending.length)}</Text>
          </View>
          <ChevronRightIcon className="text-muted-foreground" size={18} />
        </Pressable>
      ) : null}
      <TextInput
        accessibilityLabel="Items used that are not on the truck, optional"
        accessibilityLabelledBy="visit-items"
        className="min-h-20 rounded-xl border border-border bg-background px-4 py-3 text-foreground"
        editable={!busy}
        maxLength={MAX_VISIT_NOTE - 40}
        multiline
        onChangeText={items.onType}
        placeholder={truck ? 'Not on the truck? Type it: 2 door hinges, 1 tube of caulk…' : 'Type what was used: 2 door hinges, 1 tube of caulk…'}
        placeholderTextColor={theme.mutedForeground}
        textAlignVertical="top"
        value={items.typed}
      />
      <Text className="text-xs text-muted-foreground">One item a line, with how many. Sent to the office when you press Complete visit.</Text>
    </View>
  );
}
