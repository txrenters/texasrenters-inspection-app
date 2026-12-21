import { useMemo, useState } from 'react';
import { useIsFocused } from '@react-navigation/native';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ClipboardListIcon,
  ClockIcon,
  MessageSquareIcon,
  NavigationIcon,
  PhoneIcon,
  PlayCircleIcon,
  UserIcon,
} from 'lucide-react-native';
import { Alert, Linking, Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';

import { CompleteVisitSheet } from '@/src/components/CompleteVisitSheet';
import { JobMaterialsCard } from '@/src/components/JobMaterialsCard';
import { NextVisitMap } from '@/src/components/NextVisitMap';
import { NoAccessSheet } from '@/src/components/NoAccessSheet';
import { RefusedWritesCard } from '@/src/components/RefusedWritesCard';
import { VisitDetailsCard } from '@/src/components/VisitDetailsCard';
import { Button, Card } from '@/src/components/ui';
import type { Inspection } from '@/src/domain/models';
import { useInspectionActions } from '@/src/features/queries';
import { useSecondNow } from '@/src/features/useSecondNow';
import { registerIcons } from '@/src/lib/icons';
import { useThemeColors } from '@/src/lib/theme-colors';
import { INSPECTION_STATUS_TONE_CLASS, inspectionStatusPresentation } from '@/src/utils/inspection-status';
import { formatTimer, formatWorked, jobElapsed } from '@/src/utils/job-clock';
import { texasToday } from '@/src/utils/job-day';
import { isJobRemoved } from '@/src/utils/job-removed';
import { withJobNote } from '@/src/utils/job-tasks';
import { visitPlace } from '@/src/utils/next-visit';
import { startAheadWarning } from '@/src/utils/start-ahead';
import { formatVisitDay, formatVisitWindow } from '@/src/utils/visit-window';
import { directionsUrl, workOrderContacts, workOrderNumber } from '@/src/utils/work-order-visit';

registerIcons(
  AlertTriangleIcon,
  CheckCircle2Icon,
  ClipboardListIcon,
  ClockIcon,
  MessageSquareIcon,
  NavigationIcon,
  PhoneIcon,
  PlayCircleIcon,
  UserIcon,
);

const KIND: Record<string, string> = { MAINTENANCE: 'Maintenance', PEST_CONTROL: 'Pest control' };

/**
 * A work order's visit (the office, 2026-12-21): its own screen, laid out as
 * Jobber's visit is -- where it is, who to call, what the work order says --
 * and closed with Complete visit.
 *
 * It was opening the inspection's job screen, which is built around rooms,
 * videos and the tenant benefit package; none of that belongs to a repair.
 * That screen and its flow are untouched: this one is only reached for a
 * maintenance or pest control work order.
 *
 * Nothing is required before Complete visit beyond having started it, and the
 * note is optional: what a technician must record on a work order is still to
 * be decided. Starting and completing are the requests every job makes, so the
 * server's rules, its audit rows and what it tells Jobber are the same.
 */
export function WorkOrderVisit({
  item,
  pull,
  onRemoved,
}: {
  item: Inspection;
  pull: { refreshing: boolean; onRefresh: () => void };
  /** The server said the visit is no longer this technician's. */
  onRemoved: () => void;
}) {
  const id = item.id;
  const actions = useInspectionActions(id);
  const theme = useThemeColors();
  const [noAccessOpen, setNoAccessOpen] = useState(false);
  const [completing, setCompleting] = useState(false);
  /** Null until written: the sheet starts from the note a visit sent back already holds. */
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const running = item.status === 'IN_PROGRESS' && !item.submittedAt;
  const focused = useIsFocused();
  const now = useSecondNow(running && focused);
  const elapsed = jobElapsed(item, now);
  const status = inspectionStatusPresentation(item.status);

  const number = workOrderNumber(item.propertyNotes);
  const contacts = useMemo(() => workOrderContacts(item.onFile, item.propertyNotes), [item.onFile, item.propertyNotes]);
  const access = item.onFile?.access ?? [];
  const place = visitPlace(item);
  const directions = () => void Linking.openURL(directionsUrl(item.property.address, item.property.cityStateZip));
  const noteDraft = note ?? item.servicesReport?.notes ?? '';

  const startNow = () => {
    if (actions.start.isPending) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => undefined);
    actions.start.mutate(new Date().toISOString(), {
      onError: (failure) => {
        // Held on the phone is started: it is sent when it can.
        if (failure instanceof Error && failure.name === 'QueuedOfflineError') return;
        if (isJobRemoved(failure)) {
          onRemoved();
          return;
        }
        Alert.alert('The visit did not start', 'Check the connection and press Start visit again.');
      },
    });
  };
  /** A visit booked for a later day asks first, as a job does (2026-12-17). */
  const start = () => {
    const ahead = startAheadWarning(item.scheduledAt, item.property.address, texasToday());
    if (!ahead) {
      startNow();
      return;
    }
    Alert.alert(ahead.title, ahead.message, [
      { text: 'Not this job', style: 'cancel' },
      { text: 'Start anyway', onPress: startNow },
    ]);
  };

  const complete = () => {
    setError(null);
    actions.complete.mutate(
      { servicesReport: withJobNote(item.servicesReport, noteDraft) ?? undefined },
      {
        onSuccess: () => {
          setCompleting(false);
          setNote(null);
          Alert.alert('Visit completed', 'It is with the office now.', [
            { text: 'Done', onPress: () => router.replace('/(app)/(tabs)/(jobs)/inspections') },
          ]);
        },
        onError: (failure) =>
          setError(failure instanceof Error ? failure.message : 'The visit could not be completed. Try again.'),
      },
    );
  };

  return (
    <View className="flex-1 bg-background">
      <ScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ paddingBottom: 150 }}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={theme.primary} />}
      >
        {/* Where it is: one still pin, as on Home, and the phone's own maps app for the way there. */}
        <NextVisitMap className="mx-5 mt-2" label={item.property.address} onOpen={directions} place={place} />

        <View className="mx-5 mt-3 gap-3 rounded-2xl bg-card p-5">
          <View className="flex-row items-start gap-3">
            <View className="min-w-0 flex-1">
              <Text className="text-lg font-bold text-foreground">{item.property.address}</Text>
              <Text className="text-sm font-semibold text-primary">
                {KIND[item.type] ?? 'Work order'}
                {number ? ` · Work order #${number}` : ' · Work order'}
              </Text>
              <Text className="text-sm text-muted-foreground">
                {item.unitName ?? 'Entire property'} · {item.property.cityStateZip}
              </Text>
            </View>
            <View className={`rounded-full px-3 py-1 ${INSPECTION_STATUS_TONE_CLASS[status.tone].bg}`}>
              <Text className={`text-xs font-semibold ${INSPECTION_STATUS_TONE_CLASS[status.tone].text}`}>{status.label}</Text>
            </View>
          </View>

          <View className="flex-row items-center gap-1.5">
            <ClockIcon size={14} className="text-muted-foreground" />
            <Text className="text-xs text-muted-foreground">
              {formatVisitDay(item.scheduledAt)}
              {formatVisitWindow(item) ? ` · ${formatVisitWindow(item)}` : ''}
            </Text>
          </View>

          {elapsed !== null ? (
            running ? (
              <View
                accessibilityLabel={`Timer running, ${formatWorked(elapsed / 60_000)} so far`}
                className="flex-row items-center gap-2 self-start rounded-full bg-chart-2/15 px-3 py-1.5"
              >
                <ClockIcon size={16} className="text-chart-2" />
                <Text className="text-base font-bold text-chart-2" style={{ fontVariant: ['tabular-nums'] }}>
                  {formatTimer(elapsed)}
                </Text>
              </View>
            ) : (
              <View className="flex-row items-center gap-1.5">
                <CheckCircle2Icon size={14} className="text-chart-3" />
                <Text className="text-xs font-semibold text-chart-3">Took {formatWorked(elapsed / 60_000)}</Text>
              </View>
            )
          ) : null}

          {item.reopenReason ? (
            <View className="rounded-xl border border-chart-4/30 bg-chart-4/10 p-3">
              <Text className="text-xs font-semibold uppercase tracking-wide text-chart-4">Sent back by the office</Text>
              <Text className="mt-1 text-sm leading-relaxed text-foreground">{item.reopenReason}</Text>
            </View>
          ) : null}

          <Button
            accessibilityLabel={`Directions to ${item.property.address}`}
            icon={<NavigationIcon size={16} className="text-foreground" />}
            label="Directions"
            onPress={directions}
            variant="secondary"
          />
        </View>

        <RefusedWritesCard className="mx-5 mt-5" inspectionId={id} />

        {/* Who to call at the door (the office, 2026-12-21: tenant name and phone shown). */}
        <Card className="mx-5 mt-5 gap-3">
          <View className="flex-row items-center gap-2">
            <UserIcon size={16} className="text-muted-foreground" />
            <Text className="text-base font-semibold text-foreground">Tenant</Text>
          </View>
          {contacts.length ? (
            contacts.map((contact, index) => (
              <View className="gap-2" key={`${contact.name}-${index}`}>
                <Text className="text-sm font-semibold text-foreground">{contact.name}</Text>
                {contact.phones.length ? (
                  contact.phones.map((phone) => (
                    <View className="gap-2" key={phone.dial}>
                      <Text className="text-sm text-muted-foreground">{phone.display}</Text>
                      <View className="flex-row gap-2">
                        <Button
                          accessibilityLabel={`Call ${contact.name} at ${phone.display}`}
                          className="flex-1"
                          icon={<PhoneIcon size={16} className="text-foreground" />}
                          label="Call"
                          onPress={() => void Linking.openURL(`tel:${phone.dial}`)}
                          variant="secondary"
                        />
                        <Button
                          accessibilityLabel={`Text ${contact.name} at ${phone.display}`}
                          className="flex-1"
                          icon={<MessageSquareIcon size={16} className="text-foreground" />}
                          label="Text"
                          onPress={() => void Linking.openURL(`sms:${phone.dial}`)}
                          variant="secondary"
                        />
                      </View>
                    </View>
                  ))
                ) : (
                  <Text className="text-sm text-muted-foreground">No phone number on the work order.</Text>
                )}
              </View>
            ))
          ) : (
            <Text className="text-sm text-muted-foreground">No tenant is named on this work order.</Text>
          )}
          {access.length ? (
            <View className="gap-2 border-t border-border pt-3">
              {access.map((field) => (
                <View className="flex-row items-start gap-3" key={field.label}>
                  <Text className="w-28 shrink-0 text-xs uppercase tracking-wide text-muted-foreground">{field.label}</Text>
                  <Text className="flex-1 text-sm leading-relaxed text-foreground">{field.value}</Text>
                </View>
              ))}
            </View>
          ) : null}
        </Card>

        {/* What the work order says, as the maintenance app handed it over. */}
        <Card className="mx-5 mt-5 gap-3">
          <View className="flex-row items-center gap-2">
            <ClipboardListIcon size={16} className="text-muted-foreground" />
            <Text className="text-base font-semibold text-foreground">Work order</Text>
          </View>
          <Text className="text-sm leading-relaxed text-foreground" selectable>
            {item.propertyNotes?.trim() || 'The office wrote no details for this work order.'}
          </Text>
        </Card>

        {/* The visit's own instructions from Jobber, when it has any. */}
        <VisitDetailsCard className="mx-5 mt-5" details={item.visitDetails} title={item.visitTitle} />

        {/* What was taken from the truck for it; nothing where the office keeps no truck for this technician. */}
        <JobMaterialsCard className="mx-5 mt-5" inspectionId={id} onOpen={() => router.push(`/job-stock/${id}`)} />
      </ScrollView>

      <View className="absolute bottom-0 left-0 right-0 border-t border-border bg-background px-5 pb-8 pt-3">
        {item.status === 'SCHEDULED' || item.status === 'IN_PROGRESS' ? (
          <Pressable
            accessibilityHint="Ends this visit and asks the office to book it again"
            accessibilityLabel="Could not get in"
            accessibilityRole="button"
            className="mb-2 min-h-9 items-center justify-center rounded-lg py-1.5 active:opacity-70"
            onPress={() => setNoAccessOpen(true)}
          >
            <Text className="text-xs font-semibold text-muted-foreground">Could not get in?</Text>
          </Pressable>
        ) : null}
        {item.status === 'SCHEDULED' ? (
          <Pressable
            accessibilityLabel="Start visit"
            accessibilityRole="button"
            className="min-h-12 items-center justify-center rounded-xl bg-primary py-3.5 active:scale-[0.98]"
            onPress={start}
          >
            <View className="flex-row items-center gap-2">
              <PlayCircleIcon size={20} className="text-primary-foreground" />
              <Text className="text-base font-bold text-primary-foreground">Start visit</Text>
            </View>
          </Pressable>
        ) : item.status === 'IN_PROGRESS' ? (
          <Pressable
            accessibilityHint="Sends the visit to the office as done"
            accessibilityLabel="Complete visit"
            accessibilityRole="button"
            className="min-h-12 items-center justify-center rounded-xl bg-primary py-3.5 active:scale-[0.98]"
            onPress={() => {
              setError(null);
              setCompleting(true);
            }}
          >
            <View className="flex-row items-center gap-2">
              <CheckCircle2Icon size={18} className="text-primary-foreground" />
              <Text className="text-base font-bold text-primary-foreground">Complete visit</Text>
            </View>
          </Pressable>
        ) : (
          (() => {
            const needsAttention = status.tone === 'attention';
            const StatusIcon = needsAttention ? AlertTriangleIcon : CheckCircle2Icon;
            return (
              <View className="flex-row items-center gap-3 rounded-xl bg-card p-4">
                <StatusIcon size={22} className={needsAttention ? 'text-destructive' : 'text-chart-3'} />
                <View className="flex-1">
                  <Text className="text-sm font-semibold text-foreground">
                    {needsAttention ? 'Follow-up needed' : 'Visit completed'}
                  </Text>
                  <Text className="text-xs text-muted-foreground">
                    {needsAttention
                      ? 'The office has asked for another visit. They will reopen this when it is ready for you.'
                      : 'It is with the office. Nothing further is needed from you unless they reopen it.'}
                  </Text>
                </View>
              </View>
            );
          })()
        )}
      </View>

      <CompleteVisitSheet
        busy={actions.complete.isPending}
        error={error}
        note={{ draft: noteDraft, onChange: setNote }}
        onClose={() => setCompleting(false)}
        onComplete={complete}
        took={formatWorked((elapsed ?? 0) / 60_000)}
        visible={completing}
      />

      <NoAccessSheet
        busy={actions.couldNotAccess.isPending}
        onClose={() => setNoAccessOpen(false)}
        onReport={(reason) => actions.couldNotAccess.mutate(reason, { onSettled: () => setNoAccessOpen(false) })}
        visible={noAccessOpen}
      />
    </View>
  );
}
