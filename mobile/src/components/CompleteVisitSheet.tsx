import { MAX_VISIT_NOTE } from '@texasrenters/shared';
import { CameraIcon, CheckIcon, PackageIcon, PencilLineIcon } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { ScrollView, Text, TextInput, View } from 'react-native';

import { BottomSheet } from '@/src/components/BottomSheet';
import { DraftPhotoRow } from '@/src/components/VisitEntrySheet';
import { ItemsUsed } from '@/src/components/ItemsUsed';
import { Badge, Button } from '@/src/components/ui';
import { registerIcons } from '@/src/lib/icons';
import { useThemeColors } from '@/src/lib/theme-colors';
import { completeBlocker, type DraftPhoto } from '@/src/utils/visit-work';

registerIcons(CameraIcon, CheckIcon, PackageIcon, PencilLineIcon);

/**
 * One part of the sheet, as a box of its own with what it is and whether it is needed at the top (the
 * office, 2026-12-29, of the sheet as one run of text and boxes: "the card is to plain, can we add section
 * somehow?"). The photographs, the items and the note are three things, and now read as three.
 */
function SheetSection({ icon, title, badge, children }: { icon: ReactNode; title: string; badge: ReactNode; children: ReactNode }) {
  return (
    <View className="gap-3 rounded-2xl border border-border bg-card p-4">
      <View className="flex-row items-center gap-3">
        <View className="h-9 w-9 items-center justify-center rounded-full bg-muted">{icon}</View>
        <Text className="flex-1 text-base font-semibold text-foreground">{title}</Text>
        {badge}
      </View>
      {children}
    </View>
  );
}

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
          <SheetSection
            badge={none ? <Badge label="Required" tone="critical" /> : <Badge icon={({ className }) => <CheckIcon className={className} size={12} />} label="Done" tone="done" />}
            icon={<CameraIcon className="text-foreground" size={18} />}
            title="After photos"
          >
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
              {none ? 'Take at least one photo of the finished work.' : 'Sent when you press Complete visit.'}
            </Text>
          </SheetSection>
        ) : null}

        {/* What was used, counted and typed right here (2026-12-29: "instead of opening to new page can we just put it there?"). */}
        {items ? (
          <SheetSection badge={<Badge label="Optional" />} icon={<PackageIcon className="text-foreground" size={18} />} title="Items used">
            <ItemsUsed bare disabled={busy} inspectionId={items.inspectionId} onOpenMaterials={items.onOpen} />
          </SheetSection>
        ) : null}

        <SheetSection badge={<Badge label="Optional" />} icon={<PencilLineIcon className="text-foreground" size={18} />} title="Note for the office">
          <TextInput
            accessibilityLabel="Closing note for the office, optional"
            className="min-h-24 rounded-xl border border-border bg-background px-4 py-3 text-foreground"
            maxLength={MAX_VISIT_NOTE}
            multiline
            onChangeText={note.onChange}
            placeholder="What was done, and anything still needed…"
            placeholderTextColor={theme.mutedForeground}
            textAlignVertical="top"
            value={note.draft}
          />
        </SheetSection>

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
