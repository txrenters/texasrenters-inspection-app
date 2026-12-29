import { otherMaterialLine, type JobStockItem } from '@texasrenters/shared';
import { CheckIcon, MinusIcon, PlusIcon, XIcon } from 'lucide-react-native';
import { useRef, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';

import { Button } from '@/src/components/ui';
import { otherMaterialFailure, useOtherMaterials } from '@/src/features/other-materials';
import { useJobStock, useJobStockActions, useJobStockLocal } from '@/src/features/queries';
import { registerIcons } from '@/src/lib/icons';
import { useThemeColors } from '@/src/lib/theme-colors';
import { QueuedOfflineError } from '@/src/repositories/api/offline-writes';
import { newSlipKey, slipLines, stepped, takenForJob, truckStock, unrecorded, type PendingSlip } from '@/src/utils/job-stock';
import { MOST_TRUCK_ROWS, truckRows } from '@/src/utils/other-materials';
import { newVisitNoteId } from '@/src/utils/visit-work';

registerIcons(CheckIcon, MinusIcon, PlusIcon, XIcon);

/**
 * − 3 +, with buttons big enough for a thumb in a work glove. `most` stops the
 * count where there is no more to take.
 */
export function Stepper({ value, most, name, onChange, disabled = false }: { value: number; most: number; name: string; onChange: (next: number) => void; disabled?: boolean }) {
  const button = 'h-12 w-12 items-center justify-center rounded-xl border border-border bg-background active:opacity-60';
  return (
    <View className="flex-row items-center gap-2">
      <Pressable accessibilityLabel={`One fewer ${name}`} accessibilityRole="button" className={button} disabled={disabled || value <= 0} onPress={() => onChange(Math.max(0, value - 1))}>
        <MinusIcon className={value <= 0 ? 'text-muted-foreground' : 'text-foreground'} size={18} />
      </Pressable>
      <Text accessibilityLabel={`${value} ${name}`} className="w-8 text-center text-lg font-bold text-foreground">
        {value}
      </Text>
      <Pressable accessibilityLabel={`One more ${name}`} accessibilityRole="button" className={button} disabled={disabled || value >= most} onPress={() => onChange(Math.min(most, value + 1))}>
        <PlusIcon className={value >= most ? 'text-muted-foreground' : 'text-foreground'} size={18} />
      </Pressable>
    </View>
  );
}

/**
 * One item that was not on the truck: what it is, how many, Add. One id for
 * what is being typed, so Add pressed twice -- or again after a lost answer --
 * keeps one item; a new id only once it is saved. What could not be saved
 * stays typed, with why in plain words.
 */
export function OtherMaterialAdder({ inspectionId, disabled = false }: { inspectionId: string; disabled?: boolean }) {
  const theme = useThemeColors();
  const materials = useOtherMaterials(inspectionId);
  const [name, setName] = useState('');
  const [count, setCount] = useState(1);
  const [said, setSaid] = useState<string | null>(null);
  const draftId = useRef(newVisitNoteId());
  const busy = materials.add.isPending;
  const add = () => {
    if (!name.trim()) return setSaid('Type what the item is first.');
    setSaid(null);
    materials.add.mutate(
      { materialId: draftId.current, input: { name: name.trim(), quantity: Math.max(1, count), note: '' } },
      {
        onSuccess: () => {
          setName('');
          setCount(1);
          draftId.current = newVisitNoteId();
        },
        onError: (caught) => setSaid(otherMaterialFailure(caught)),
      },
    );
  };
  return (
    <View className="gap-2">
      <TextInput
        accessibilityLabel="Item used that was not on the truck"
        className="min-h-12 rounded-xl border border-input bg-background px-4 text-base text-foreground"
        editable={!busy && !disabled}
        maxLength={120}
        onChangeText={(text) => {
          setName(text);
          setSaid(null);
        }}
        onSubmitEditing={add}
        placeholder="Type the item: door hinge, caulk…"
        placeholderTextColor={theme.mutedForeground}
        returnKeyType="done"
        value={name}
      />
      <View className="flex-row items-center justify-between gap-3">
        <Stepper disabled={busy || disabled} most={999} name={name.trim() || 'item'} onChange={(next) => setCount(Math.max(1, next))} value={count} />
        <Button busy={busy} busyLabel="Adding…" className="flex-1" disabled={disabled} label="Add" onPress={add} variant="secondary" />
      </View>
      {said ? (
        <Text accessibilityRole="alert" className="text-sm text-destructive">
          {said}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * What was used on the job, right where the technician is (the office,
 * 2026-12-29, of the Complete visit sheet opening the Materials page:
 * "instead of opening to new page can we just put it there? also please make
 * the ui/ux super friendly").
 *
 * - **From the truck**, where the office keeps one for this technician: its
 *   items with − and +, a search once there are more than a few, and one
 *   button that takes what was counted. Recorded as the Materials page records
 *   it -- kept on the phone first, so it goes later with no signal.
 * - **Not on the truck**: type it, how many, Add.
 * - **Used on this job**: everything recorded so far, each with a tick; one
 *   typed by hand can be taken off by whoever added it.
 *
 * Scanning a label and putting something back stay on the Materials page,
 * which `onOpenMaterials` opens: a camera needs the whole screen.
 *
 * The same small reads the job's Materials row makes, kept with the job's
 * data; a write only on a press. Nothing is asked for on a timer, and no
 * billed provider is called.
 */
export function ItemsUsed({
  inspectionId,
  disabled = false,
  bare = false,
  onOpenMaterials,
}: {
  inspectionId: string;
  disabled?: boolean;
  /** Inside a section that already says what this is: no heading of its own. */
  bare?: boolean;
  onOpenMaterials?: () => void;
}) {
  const theme = useThemeColors();
  const stock = useJobStock(inspectionId);
  const local = useJobStockLocal(inspectionId);
  const actions = useJobStockActions(inspectionId);
  const others = useOtherMaterials(inspectionId);
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [search, setSearch] = useState('');
  const [said, setSaid] = useState<string | null>(null);
  const recording = useRef(false);

  const data = stock.data;
  const place = data?.places[0] ?? null;
  const waiting = unrecorded(local.data?.pending ?? [], data?.slips ?? []);
  const offered: JobStockItem[] = data && place ? truckStock(data.stock, place.id, waiting, data.slips) : [];
  const rows = truckRows(offered, quantities, search);
  const { lines, named } = slipLines(offered, quantities);
  const units = lines.reduce((sum, line) => sum + line.quantity, 0);
  const taken = takenForJob(data?.taken ?? [], waiting, data?.slips ?? []);

  const take = () => {
    if (!place || !lines.length || recording.current) return;
    recording.current = true;
    const slip: PendingSlip = { inspectionId, kind: 'WITHDRAWAL', placeId: place.id, lines, clientRequestId: newSlipKey(), named, queuedAt: new Date().toISOString() };
    setQuantities({});
    setSearch('');
    setSaid(null);
    actions.record.mutate(slip, {
      // Kept on the phone is not a failure: it goes when the signal is back, and is counted above already.
      onError: (caught) => {
        if (!(caught instanceof QueuedOfflineError)) setSaid(caught instanceof Error && caught.message ? caught.message : 'That could not be recorded. Try again.');
      },
      onSettled: () => {
        recording.current = false;
      },
    });
  };

  return (
    <View className="gap-4">
      {bare ? (
        <Text className="text-sm text-muted-foreground">What did you use on this job? Skip this if nothing.</Text>
      ) : (
        <View className="gap-0.5">
          <Text className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Items used · optional</Text>
          <Text className="text-sm text-muted-foreground">What did you use on this job? Skip this if nothing.</Text>
        </View>
      )}

      {taken.length || others.items.length ? (
        <View className="gap-2 rounded-xl bg-muted p-3">
          <Text className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Used on this job</Text>
          {taken.map((item) => (
            <View className="flex-row items-center gap-2" key={`truck:${item.itemId}`}>
              <CheckIcon className="text-primary" size={16} />
              <Text className="flex-1 text-sm font-semibold text-foreground">
                {item.quantity} × {item.name}
              </Text>
              <Text className="text-xs text-muted-foreground">truck</Text>
            </View>
          ))}
          {others.items.map((item) => (
            <View className="flex-row items-center gap-2" key={`hand:${item.id}`}>
              <CheckIcon className="text-primary" size={16} />
              <Text className="flex-1 text-sm font-semibold text-foreground">{otherMaterialLine(item)}</Text>
              <Pressable
                accessibilityLabel={`Remove ${item.name}`}
                accessibilityRole="button"
                className="h-9 w-9 items-center justify-center rounded-full active:opacity-60"
                disabled={disabled || others.remove.isPending}
                onPress={() => others.remove.mutate(item.id, { onError: (caught) => setSaid(otherMaterialFailure(caught)) })}
              >
                <XIcon className="text-muted-foreground" size={16} />
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}

      {place && offered.length ? (
        <View className="gap-3 border-t border-border pt-4">
          <Text className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">From {place.name}</Text>
          {offered.length > MOST_TRUCK_ROWS ? (
            <TextInput
              accessibilityLabel={`Search ${place.name}`}
              autoCorrect={false}
              className="min-h-12 rounded-xl border border-input bg-background px-4 text-base text-foreground"
              editable={!disabled}
              onChangeText={setSearch}
              placeholder="Search the truck…"
              placeholderTextColor={theme.mutedForeground}
              value={search}
            />
          ) : null}
          {rows.map((item) => (
            <View className="flex-row items-center gap-3" key={item.itemId}>
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="text-sm font-semibold text-foreground">{item.name}</Text>
                <Text className="text-xs text-muted-foreground">{item.quantity} in the truck</Text>
              </View>
              <Stepper
                disabled={disabled}
                most={item.quantity}
                name={item.name}
                onChange={(next) => setQuantities((all) => stepped(all, item.itemId, next - (all[item.itemId] ?? 0), item.quantity))}
                value={quantities[item.itemId] ?? 0}
              />
            </View>
          ))}
          {!rows.length ? <Text className="text-sm text-muted-foreground">Nothing in the truck has those words.</Text> : null}
          {offered.length > MOST_TRUCK_ROWS && !search.trim() ? <Text className="text-xs text-muted-foreground">Search to see the rest of the truck.</Text> : null}
          {units ? <Button disabled={disabled || actions.record.isPending} label={`Take ${units} from ${place.name}`} onPress={take} /> : null}
        </View>
      ) : null}

      <View className="gap-2 border-t border-border pt-4">
        <Text className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{place && offered.length ? 'Not on the truck' : 'Add what you used'}</Text>
        <OtherMaterialAdder disabled={disabled} inspectionId={inspectionId} />
      </View>

      {said ? (
        <Text accessibilityRole="alert" className="text-sm text-destructive">
          {said}
        </Text>
      ) : null}

      {onOpenMaterials && place ? (
        <Pressable accessibilityRole="link" className="min-h-10 justify-center border-t border-border pt-3 active:opacity-60" disabled={disabled} onPress={onOpenMaterials}>
          <Text className="text-sm font-semibold text-primary">Scan a label, or put something back</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
