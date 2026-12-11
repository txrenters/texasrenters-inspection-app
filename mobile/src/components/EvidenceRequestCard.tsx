import { CameraIcon, CheckIcon, InboxIcon } from 'lucide-react-native';
import { Pressable, Text, View } from 'react-native';

import type { EvidenceRequest } from '../domain/models';
import { registerIcons } from '../lib/icons';

registerIcons(CameraIcon, CheckIcon, InboxIcon);

/**
 * What the office has asked for in this area.
 *
 * Back on the area (the office, 2026-12-12), with the console's way to ask:
 * the office reads the report, something the technician should have
 * photographed is not there, and it asks for it -- on a job already
 * submitted too. The job is not sent back and stays submitted; this card is
 * how the request is read and answered. It is shown at the top of the area,
 * because it is the reason the technician is standing there again.
 *
 * "Take Photos" opens the camera on this area as it is. Not "Change
 * Evidence": that reopens the area, which a submitted job refuses, and what
 * is asked for is more evidence, not other evidence.
 *
 * Marking it done is the technician's own call rather than something inferred
 * from a new upload arriving — only they know whether what they just captured
 * is what was actually asked for.
 */
export function EvidenceRequestCard({
  requests,
  resolving = false,
  onResolve,
  onCapture,
}: {
  requests: readonly EvidenceRequest[];
  resolving?: boolean;
  onResolve: (requestId: string) => void;
  /** Opens the camera on this area, to add to what it already has. */
  onCapture: () => void;
}) {
  if (!requests.length) return null;
  return (
    <View className="mx-5 mt-4 rounded-2xl border border-chart-4/30 bg-chart-4/10 p-5">
      <View className="flex-row items-center gap-2">
        <InboxIcon size={17} className="text-chart-4" />
        <Text className="text-base font-semibold text-chart-4">
          The office asked for more evidence
        </Text>
      </View>

      {requests.map((request) => (
        <View className="mt-3 rounded-xl bg-card p-4" key={request.id}>
          {/* An empty item list means the whole area. Saying which, in words,
              stops a technician re-walking a room when one detail was wanted —
              or photographing one wall when a re-walk was. */}
          <Text className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {request.items.length ? request.items.join(' · ') : 'Whole area'}
          </Text>
          <Text className="mt-1.5 text-sm leading-6 text-foreground">{request.note}</Text>
          <Pressable
            accessibilityHint="Opens the camera to add photographs to this area"
            accessibilityLabel="Take the photos the office asked for"
            accessibilityRole="button"
            className="mt-3 min-h-12 flex-row items-center justify-center gap-2 rounded-xl bg-primary py-3 active:scale-[0.98]"
            onPress={onCapture}
          >
            <CameraIcon size={16} className="text-primary-foreground" />
            <Text className="font-semibold text-primary-foreground">Take Photos</Text>
          </Pressable>
          <Pressable
            accessibilityLabel="Mark this request done"
            accessibilityRole="button"
            accessibilityState={{ busy: resolving, disabled: resolving }}
            className="mt-2 min-h-12 flex-row items-center justify-center gap-2 rounded-xl bg-muted py-3 active:scale-[0.98]"
            disabled={resolving}
            onPress={() => onResolve(request.id)}
          >
            <CheckIcon size={16} className="text-primary" />
            <Text className="font-semibold text-primary">
              {resolving ? 'Saving…' : "I've captured this"}
            </Text>
          </Pressable>
        </View>
      ))}
    </View>
  );
}
