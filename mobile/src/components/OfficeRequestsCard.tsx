import { router } from 'expo-router';
import { ChevronRightIcon, InboxIcon } from 'lucide-react-native';
import { Pressable, Text, View } from 'react-native';

import { useOpenEvidenceRequests } from '@/src/features/queries';
import { registerIcons } from '@/src/lib/icons';

registerIcons(ChevronRightIcon, InboxIcon);

/**
 * Everything the office is waiting on, across every job, on the Home screen.
 *
 * On Home rather than inside a job: a request is for a job already submitted
 * (the office, 2026-12-12), which is in History and nowhere the technician
 * would look today, and it exists because the office needs them to go
 * somewhere they were not otherwise going. Nothing is drawn while there is
 * nothing waiting -- the Requests tab this replaces sat empty for months.
 *
 * Each row opens the area it is about, where the request is read in full,
 * answered with photographs and marked captured.
 */
export function OfficeRequestsCard({ className = '' }: { className?: string }) {
  const requests = useOpenEvidenceRequests().data ?? [];
  if (!requests.length) return null;

  return (
    <View className={`rounded-2xl border border-chart-4/30 bg-chart-4/10 p-4 ${className}`}>
      <View className="flex-row items-center gap-2">
        <InboxIcon size={17} className="text-chart-4" />
        <Text className="text-base font-semibold text-chart-4">
          {requests.length === 1
            ? 'The office asked for more photos'
            : `The office asked for more photos in ${requests.length} areas`}
        </Text>
      </View>
      {requests.map((request) => (
        <Pressable
          accessibilityHint="Opens the area this request is about"
          accessibilityLabel={`${request.roomName} at ${request.propertyName}. ${request.note}`}
          accessibilityRole="button"
          className="mt-3 flex-row items-center gap-3 rounded-xl bg-card p-4 active:scale-[0.98]"
          key={request.id}
          onPress={() =>
            router.push({
              pathname: '/(app)/areas/[id]',
              params: { id: request.roomId, inspectionId: request.inspectionId },
            })
          }
        >
          <View className="min-w-0 flex-1 gap-1">
            <Text className="text-sm font-semibold text-foreground">{request.roomName}</Text>
            <Text className="text-xs text-muted-foreground">
              {request.propertyName}
              {request.unitName ? ` · ${request.unitName}` : ''}
            </Text>
            {/* The note is what the office could not see in the report. Never truncated. */}
            <Text className="mt-1 text-sm leading-5 text-foreground">{request.note}</Text>
          </View>
          <ChevronRightIcon size={18} className="text-muted-foreground" />
        </Pressable>
      ))}
    </View>
  );
}
