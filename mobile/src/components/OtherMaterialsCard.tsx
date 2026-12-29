import { OTHER_MATERIAL_NAME_MAX, OTHER_MATERIAL_NOTE_MAX, otherMaterialLine } from '@texasrenters/shared';
import { useRef, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';

import { Button, Card } from '@/src/components/ui';
import { otherMaterialFailure, useOtherMaterials } from '@/src/features/other-materials';
import { useThemeColors } from '@/src/lib/theme-colors';
import { otherMaterialProblem, quantityTyped } from '@/src/utils/other-materials';
import { newVisitNoteId } from '@/src/utils/visit-work';

/**
 * What was used on the job that was not on the truck (the office, 2026-12-29:
 * "why technician cannot input any materials, why it needs to be search, if
 * the item is not ont truck at least they can record it").
 *
 * Above it, the Materials screen takes items off a truck's stock, so it offers
 * only what a truck holds. Here an item is typed: what it is, how many, and a
 * note if it helps. It is kept on the job for the office and touches no
 * truck's count. Whoever added an item can take it off again.
 *
 * One id for what is being typed, so Add pressed twice -- or again after a
 * lost answer -- keeps one item; a new id only once it is saved.
 */
export function OtherMaterialsCard({ inspectionId, className = '' }: { inspectionId: string; className?: string }) {
  const theme = useThemeColors();
  const materials = useOtherMaterials(inspectionId);
  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [note, setNote] = useState('');
  const [said, setSaid] = useState<string | null>(null);
  const draftId = useRef(newVisitNoteId());
  const busy = materials.add.isPending;

  const add = () => {
    const problem = otherMaterialProblem(name, quantity);
    if (problem) return setSaid(problem);
    setSaid(null);
    materials.add.mutate(
      { materialId: draftId.current, input: { name: name.trim(), quantity: quantityTyped(quantity)!, note: note.trim() } },
      {
        onSuccess: () => {
          setName('');
          setQuantity('1');
          setNote('');
          draftId.current = newVisitNoteId();
        },
        // What was typed stays in the boxes, to send again.
        onError: (caught) => setSaid(otherMaterialFailure(caught)),
      },
    );
  };

  return (
    <Card className={`gap-4 ${className}`}>
      <View className="gap-1">
        <Text className="text-base font-semibold text-foreground">Not on the truck</Text>
        <Text className="text-xs leading-relaxed text-muted-foreground">
          Used something the truck did not have, or bought on the way? Write it here. It goes to the office with this job and changes no truck&apos;s stock.
        </Text>
      </View>

      {materials.items.length ? (
        <View className="gap-3">
          {materials.items.map((item) => (
            <View className="flex-row items-start gap-3" key={item.id}>
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="text-sm font-semibold text-foreground">{otherMaterialLine(item)}</Text>
                {item.note ? <Text className="text-sm text-muted-foreground">{item.note}</Text> : null}
              </View>
              <Pressable
                accessibilityLabel={`Remove ${item.name}`}
                accessibilityRole="button"
                className="min-h-9 justify-center px-1 active:opacity-60"
                disabled={materials.remove.isPending}
                onPress={() => materials.remove.mutate(item.id, { onError: (caught) => setSaid(otherMaterialFailure(caught)) })}
              >
                <Text className="text-xs font-semibold text-destructive">Remove</Text>
              </Pressable>
            </View>
          ))}
        </View>
      ) : materials.failed ? (
        <Text className="text-xs text-muted-foreground">What was written before could not be loaded. Pull down to try again.</Text>
      ) : null}

      <View className="gap-2">
        <TextInput
          accessibilityLabel="Item used that was not on the truck"
          className="min-h-12 rounded-xl border border-input bg-card px-4 text-base text-foreground"
          editable={!busy}
          maxLength={OTHER_MATERIAL_NAME_MAX}
          onChangeText={setName}
          placeholder="What it is: door hinge, tube of caulk…"
          placeholderTextColor={theme.mutedForeground}
          value={name}
        />
        <View className="flex-row gap-2">
          <TextInput
            accessibilityLabel="How many"
            className="min-h-12 w-24 rounded-xl border border-input bg-card px-4 text-base text-foreground"
            editable={!busy}
            keyboardType="decimal-pad"
            maxLength={7}
            onChangeText={setQuantity}
            placeholder="How many"
            placeholderTextColor={theme.mutedForeground}
            selectTextOnFocus
            value={quantity}
          />
          <TextInput
            accessibilityLabel="Note, optional"
            className="min-h-12 flex-1 rounded-xl border border-input bg-card px-4 text-base text-foreground"
            editable={!busy}
            maxLength={OTHER_MATERIAL_NOTE_MAX}
            onChangeText={setNote}
            placeholder="Note (optional)"
            placeholderTextColor={theme.mutedForeground}
            value={note}
          />
        </View>
        {said ? (
          <Text accessibilityRole="alert" className="text-xs text-destructive">
            {said}
          </Text>
        ) : null}
        <Button busy={busy} busyLabel="Saving…" label="Add item" onPress={add} variant="secondary" />
      </View>
    </Card>
  );
}
