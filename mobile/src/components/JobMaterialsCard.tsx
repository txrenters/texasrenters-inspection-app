import { ChevronRightIcon } from 'lucide-react-native';
import { Pressable, Text, View } from 'react-native';

import { Card } from '@/src/components/ui';
import { useOtherMaterials } from '@/src/features/other-materials';
import { useJobStock, useJobStockLocal } from '@/src/features/queries';
import { registerIcons } from '@/src/lib/icons';
import { materialsLine, showsMaterials, takenForJob, unrecorded } from '@/src/utils/job-stock';
import { otherMaterialsCount } from '@/src/utils/other-materials';

registerIcons(ChevronRightIcon);

/**
 * The job's materials, as one row on the job screen (2026-11-19, phase 7):
 * what has been taken for it so far, opening the Materials screen.
 *
 * On every job since 2026-12-29: it was shown only where the office keeps a
 * truck this technician may use, and a technician with none had no way to
 * the Materials screen -- where what was not on a truck is now written
 * ("if the item is not ont truck at least they can record it"). Two small
 * reads when the job opens, kept with the job's other data; nothing is asked
 * for again on a timer.
 */
export function JobMaterialsCard({ inspectionId, onOpen, className = '' }: { inspectionId: string; onOpen: () => void; className?: string }) {
  const stock = useJobStock(inspectionId);
  const local = useJobStockLocal(inspectionId);
  const others = useOtherMaterials(inspectionId);
  // A slip the server already has is counted there, not again as waiting.
  const pending = unrecorded(local.data?.pending ?? [], stock.data?.slips ?? []);
  const refused = local.data?.refused ?? [];
  const truck = showsMaterials(stock.data, pending, refused);
  const byHand = otherMaterialsCount(others.items);
  const line = [truck ? materialsLine(takenForJob(stock.data?.taken ?? [], pending), pending.length) : null, byHand].filter(Boolean).join(' · ');

  return (
    <Card className={`p-0 ${className}`} density="row">
      <Pressable accessibilityHint="Opens what was used on this job: from the truck, or written by hand" accessibilityRole="button" className="flex-row items-center gap-3 p-4 active:opacity-60" onPress={onOpen}>
        <View className="flex-1 gap-1">
          <Text className="text-base font-semibold text-foreground">Materials</Text>
          <Text className="text-sm text-muted-foreground">{line || 'Record what was used on this job'}</Text>
          {refused.length ? (
            <Text accessibilityRole="alert" className="text-sm font-semibold text-destructive">
              {refused.length === 1 ? '1 was not recorded. Open to see why.' : `${refused.length} were not recorded. Open to see why.`}
            </Text>
          ) : null}
        </View>
        <ChevronRightIcon className="text-muted-foreground" size={20} />
      </Pressable>
    </Card>
  );
}
