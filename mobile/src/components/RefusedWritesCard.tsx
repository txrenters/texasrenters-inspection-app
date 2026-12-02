import { Text, View } from 'react-native';

import { Button } from '@/src/components/ui';
import { useDismissRefusedWrites, useRefusedWrites } from '@/src/features/queries';
import { refusedWritesSummary } from '@/src/utils/refused-writes';

/**
 * What this phone saved for the job and TexasRenters did not take (2026-12-02).
 *
 * A Start job or Submit Evidence pressed with no signal is sent later, and if
 * the server refuses it then -- Jobber completed the job meanwhile -- the queue
 * lets it go. It used to go without a word. Said here, on the job, until the
 * technician has read it, as the Materials screen does for a refused slip.
 * Nothing at all where nothing was refused.
 */
export function RefusedWritesCard({ inspectionId, className = '' }: { inspectionId: string; className?: string }) {
  const refused = useRefusedWrites(inspectionId);
  const dismiss = useDismissRefusedWrites(inspectionId);
  const rows = refused.data ?? [];
  if (!rows.length) return null;
  const { lines, reasons } = refusedWritesSummary(rows);

  return (
    <View className={`gap-2 rounded-2xl border border-destructive/30 bg-destructive/10 p-4 ${className}`}>
      <Text accessibilityRole="alert" className="text-base font-semibold text-destructive">
        Not recorded by TexasRenters
      </Text>
      {lines.map((line) => (
        <Text className="text-sm font-semibold text-foreground" key={line}>
          {line}
        </Text>
      ))}
      {reasons.map((reason) => (
        <Text className="text-sm leading-relaxed text-foreground" key={reason}>
          {reason}
        </Text>
      ))}
      <Text className="text-sm leading-relaxed text-muted-foreground">Tell the office, so nothing is missed.</Text>
      <Button
        busy={dismiss.isPending}
        label="OK, I have read this"
        onPress={() => dismiss.mutate(rows.map((row) => row.id))}
        variant="secondary"
      />
    </View>
  );
}
