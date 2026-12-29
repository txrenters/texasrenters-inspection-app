import { otherMaterialLine } from '@texasrenters/shared';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { OtherMaterialAdder } from '@/src/components/ItemsUsed';
import { Card } from '@/src/components/ui';
import { otherMaterialFailure, useOtherMaterials } from '@/src/features/other-materials';

/**
 * What was used on the job that was not on the truck (the office, 2026-12-29:
 * "why technician cannot input any materials, why it needs to be search, if
 * the item is not ont truck at least they can record it").
 *
 * Above it, the Materials screen takes items off a truck's stock, so it offers
 * only what a truck holds. Here an item is typed, with how many. It is kept on
 * the job for the office and touches no truck's count. Whoever added an item
 * can take it off again. The same three controls as on the Complete visit
 * sheet: type it, − and +, Add.
 */
export function OtherMaterialsCard({ inspectionId, className = '' }: { inspectionId: string; className?: string }) {
  const materials = useOtherMaterials(inspectionId);
  const [said, setSaid] = useState<string | null>(null);
  return (
    <Card className={`gap-4 ${className}`}>
      <View className="gap-1">
        <Text className="text-base font-semibold text-foreground">Not on the truck</Text>
        <Text className="text-sm leading-relaxed text-muted-foreground">Used something the truck did not have? Type it and tap Add. The office sees it with this job.</Text>
      </View>

      {materials.items.length ? (
        <View className="gap-3">
          {materials.items.map((item) => (
            <View className="flex-row items-center gap-3" key={item.id}>
              <Text className="min-w-0 flex-1 text-sm font-semibold text-foreground">{otherMaterialLine(item)}</Text>
              <Pressable
                accessibilityLabel={`Remove ${item.name}`}
                accessibilityRole="button"
                className="min-h-10 justify-center px-2 active:opacity-60"
                disabled={materials.remove.isPending}
                onPress={() => materials.remove.mutate(item.id, { onError: (caught) => setSaid(otherMaterialFailure(caught)) })}
              >
                <Text className="text-sm font-semibold text-destructive">Remove</Text>
              </Pressable>
            </View>
          ))}
        </View>
      ) : materials.failed ? (
        <Text className="text-sm text-muted-foreground">What was written before could not be loaded. Pull down to try again.</Text>
      ) : null}

      <OtherMaterialAdder inspectionId={inspectionId} />
      {said ? (
        <Text accessibilityRole="alert" className="text-sm text-destructive">
          {said}
        </Text>
      ) : null}
    </Card>
  );
}
