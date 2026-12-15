import { MapPinIcon } from 'lucide-react-native';
import { Text, View } from 'react-native';

import { BottomSheet } from '@/src/components/BottomSheet';
import { Button } from '@/src/components/ui';
import { registerIcons } from '@/src/lib/icons';
import { LOCATION_NOTICE } from '@/src/location/location-consent';

registerIcons(MapPinIcon);

/**
 * What is recorded, said before the phone asks.
 *
 * Shown once, before the first location prompt (see `ShiftAutoStart`). Google
 * Play reviews the location permissions from a video of exactly this sheet
 * followed by the system prompt, so it is its own screen rather than a line in
 * Settings, and it comes first rather than after the answer.
 *
 * "Not now" is a real answer: recording is paused, which the office sees and
 * the technician can undo with the switch in Settings. The back button only
 * puts the question off until the app is next opened.
 */
export function LocationNoticeSheet({
  visible,
  onContinue,
  onNotNow,
  onPutOff,
}: {
  visible: boolean;
  onContinue: () => void;
  onNotNow: () => void;
  onPutOff: () => void;
}) {
  return (
    <BottomSheet accessibilityRole="alert" className="max-h-[88%]" onClose={onPutOff} visible={visible}>
      <View className="gap-4">
        <View className="flex-row items-center gap-3">
          <View className="h-11 w-11 items-center justify-center rounded-full bg-chart-2/15">
            <MapPinIcon size={22} className="text-chart-2" />
          </View>
          <Text className="min-w-0 flex-1 text-lg font-bold text-foreground">{LOCATION_NOTICE.title}</Text>
        </View>
        <View className="gap-2">
          {LOCATION_NOTICE.body.map((line) => (
            <Text key={line} className="text-sm text-foreground">
              {line}
            </Text>
          ))}
          <Text className="text-sm text-muted-foreground">{LOCATION_NOTICE.next}</Text>
        </View>
        <View className="flex-row gap-3">
          <Button className="flex-1" label={LOCATION_NOTICE.decline} onPress={onNotNow} variant="secondary" />
          <Button className="flex-1" label={LOCATION_NOTICE.accept} onPress={onContinue} />
        </View>
      </View>
    </BottomSheet>
  );
}
