import { MAX_VISIT_NOTE } from '@texasrenters/shared';
import { ScrollView, Text, TextInput, View } from 'react-native';

import { BottomSheet } from '@/src/components/BottomSheet';
import { Button } from '@/src/components/ui';
import { useThemeColors } from '@/src/lib/theme-colors';

/**
 * A work order's last step: Complete visit, confirmed (the office, 2026-12-21:
 * "instead of done change it to complete visit").
 *
 * Only a note is asked, and it is optional: what a technician must record on a
 * work order is not decided yet, so nothing here refuses the visit.
 */
export function CompleteVisitSheet({
  visible,
  busy = false,
  took,
  note,
  error,
  onClose,
  onComplete,
}: {
  visible: boolean;
  busy?: boolean;
  /** "42 min". */
  took: string;
  note: { draft: string; onChange: (next: string) => void };
  /** Why the last try did not go through. */
  error?: string | null;
  onClose: () => void;
  onComplete: () => void;
}) {
  const theme = useThemeColors();
  return (
    <BottomSheet accessibilityRole="alert" className="max-h-[92%]" onClose={onClose} visible={visible}>
      <ScrollView contentContainerStyle={{ gap: 16 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <View className="gap-1">
          <Text className="text-lg font-bold text-foreground">Complete this visit?</Text>
          <Text className="text-sm text-muted-foreground">Took {took}. It goes to the office as done.</Text>
        </View>

        <View className="gap-1">
          <Text className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground" nativeID="visit-note">
            Note for the office
          </Text>
          <TextInput
            accessibilityLabel="Note for the office, optional"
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

        {error ? (
          <Text accessibilityRole="alert" className="text-sm text-destructive">
            {error}
          </Text>
        ) : null}

        <View className="gap-3">
          <Button busy={busy} busyLabel="Completing…" label="Complete visit" onPress={onComplete} />
          <Button disabled={busy} label="Keep working" onPress={onClose} variant="secondary" />
        </View>
      </ScrollView>
    </BottomSheet>
  );
}
