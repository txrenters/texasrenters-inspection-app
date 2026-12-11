import type { PropsWithChildren } from 'react';
import { useEffect } from 'react';
import Constants from 'expo-constants';
import type * as ExpoNotifications from 'expo-notifications';
import { router } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { AppState, Platform } from 'react-native';
import { io, type Socket } from 'socket.io-client';

import { getSession, onSessionChange } from '../auth/session';
import { environment, isDemoMode, resolveEasProjectId } from '../config/environment';
import { queryKeys } from '../features/queries';
import { reportError } from '../lib/error-log';
import { verifyQueries } from '../features/state-consistency';
import { requestJson } from '../repositories/api/repositories';
import { forgetApiRecords } from '../storage/offline-record-cache';
import { areNotificationsEnabled, usePreferencesStore } from '../stores/preferences.store';
import { JOB_LEAVES_THE_PHONE, notificationTarget, withoutJob } from '../utils/job-removed';
import { loadNotifications, shouldNotifyLocally } from './notifications';
import { pushDeviceStorage } from './push-device-storage';

type NotificationsModule = typeof ExpoNotifications;

interface InspectionChangedEvent {
  inspectionId: string;
  kind:
    | 'ASSIGNED'
    | 'REASSIGNED'
    | 'UNASSIGNED'
    | 'CANCELLED'
    | 'UPDATED'
    | 'REOPENED'
    | 'EVIDENCE_REQUESTED'
    /** This technician's own change, reaching their other devices. Never notified. */
    | 'SYNCED';
  occurredAt: string;
  /** The job in words, "605 Sorrento Dr · Nov 27", on a CANCELLED event. */
  detail?: string;
}

export function TechnicianRealtimeProvider({ children }: PropsWithChildren) {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (isDemoMode) return;
    let socket: Socket | undefined;
    let disposed = false;
    let registeredPushToken: string | undefined;
    let notificationResponse: { remove(): void } | undefined;

    const refreshAssignments = () => {
      void verifyQueries(queryClient, [queryKeys.dashboard, queryKeys.inspectionsRoot]);
    };

    /**
     * A job cancelled, deleted or given to someone else, gone from the phone at
     * once (the office, 2026-10-07): from the home screen, every list, the
     * reminders set for it -- the reminder sync follows the active list -- and
     * the route. Out of signal it would otherwise open again from its offline
     * copy.
     */
    const leaveThePhone = (inspectionId: string) => {
      queryClient.setQueriesData({ queryKey: queryKeys.inspectionsRoot }, (data: unknown) =>
        withoutJob(data, inspectionId),
      );
      queryClient.setQueryData(queryKeys.dashboard, (data: unknown) => withoutJob(data, inspectionId));
      void verifyQueries(queryClient, [queryKeys.dayRoute]);
      void forgetApiRecords([
        `inspection:${inspectionId}`,
        `inspection-context:${inspectionId}`,
        `inspection-report:${inspectionId}`,
      ]).catch(() => undefined);
    };

    const connect = async () => {
      const baseUrl = environment.realtimeBaseUrls[0];
      if (!baseUrl || disposed) return;
      const session = await getSession();
      if (!session || disposed) return;
      if (!registeredPushToken) {
        registeredPushToken = await registerRemotePushDevice();
      }
      // A switch-off that could not reach the server is finished here, on the
      // next connection, rather than leaving the device registered for good.
      if (!areNotificationsEnabled()) void unregisterRemotePushDevice();
      socket?.disconnect();
      socket = io(`${baseUrl}/technician-events`, {
        /**
         * Read on every connection, so a reconnect carries the token as it is
         * now. A token captured once meant tearing the socket down and building
         * it again every time the session renewed -- every twenty-odd minutes --
         * and each rebuild refreshed the job lists.
         */
        auth: (send) => {
          void getSession()
            .then((current) => send({ accessToken: current?.accessToken }))
            .catch(() => send({}));
        },
        transports: ['websocket'],
        reconnection: true,
        reconnectionDelay: 1_000,
        /**
         * A minute at most between tries. Ten seconds, forever, with no signal
         * in a basement or on a rural road, kept the radio waking for a
         * connection that could not happen (2026-10-06).
         */
        reconnectionDelayMax: 60_000,
      });
      socket.on('technician:ready', refreshAssignments);
      socket.on('inspection:changed', (event: InspectionChangedEvent) => {
        // Out of every list before the refetch, rather than after it.
        if (JOB_LEAVES_THE_PHONE.has(event.kind)) leaveThePhone(event.inspectionId);
        refreshAssignments();
        void verifyQueries(queryClient, [
          queryKeys.inspection(event.inspectionId),
          // What the office is waiting on, on every kind of change and not
          // only EVIDENCE_REQUESTED: a request withdrawn, answered or on a job
          // given to someone else all change what is still waiting.
          queryKeys.openEvidenceRequests,
          queryKeys.evidenceRequests(event.inspectionId),
        ]);
        // Not only when no token is registered: a foreground push arrives and
        // is then dropped without being shown, so a technician working inside
        // one inspection heard nothing about the next one. See
        // shouldNotifyLocally for what was measured and why the app state is
        // part of the rule.
        if (shouldNotifyLocally(Boolean(registeredPushToken), AppState.currentState))
          void notifyTechnician(event.kind, event.inspectionId, event.detail).catch(() => undefined);
      });
    };

    const connectSafely = () => {
      void connect().catch(() => undefined);
    };

    /**
     * Connected while the app is on screen, and only then.
     *
     * An iPhone keeps this app running in a pocket for its location task, and
     * the socket ran with it: a ping every 25 seconds, and reconnections in
     * every dead zone, all day, for events nobody could see. Away from the
     * screen a change reaches the technician as a push; back on it, the lists
     * are refreshed and the socket resumes.
     */
    const appState = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        socket?.disconnect();
        return;
      }
      refreshAssignments();
      if (socket) {
        if (!socket.connected) socket.connect();
      } else connectSafely();
    });
    // Built once per signed-in session -- the token is read on each connection
    // (see `auth` above) -- and torn down when the session goes.
    /**
     * The Settings toggle, followed while the app runs.
     *
     * Off used to stop only what this app raises itself. The device stayed
     * registered, so the server kept pushing, and a push is shown whether the
     * app is open or not. Off now removes the registration; on restores it.
     */
    const unsubscribePreference = usePreferencesStore.subscribe((state, previous) => {
      if (state.notificationsEnabled === previous.notificationsEnabled) return;
      if (!state.notificationsEnabled) {
        registeredPushToken = undefined;
        void unregisterRemotePushDevice();
        return;
      }
      void registerRemotePushDevice().then((token) => {
        if (!disposed) registeredPushToken = token;
      });
    });
    const unsubscribeSession = onSessionChange((session) => {
      if (!session) {
        socket?.disconnect();
        socket = undefined;
        return;
      }
      // A renewed session needs no new socket: the next connection reads it.
      if (!socket && AppState.currentState === 'active') connectSafely();
    });
    void loadNotifications()
      .then((Notifications) => {
        if (!Notifications || disposed) return;
        notificationResponse = Notifications.addNotificationResponseReceivedListener((response) => {
          // A cancelled job opens the list, not a job that is no longer there.
          const target = notificationTarget(response.notification.request.content.data);
          if (target) router.push(target as never);
        });
      })
      .catch(() => undefined);
    // Not when iOS started the app in the background for its location task:
    // the socket waits for the screen, like every reconnection.
    if (AppState.currentState !== 'background') connectSafely();

    return () => {
      disposed = true;
      socket?.disconnect();
      appState.remove();
      unsubscribePreference();
      unsubscribeSession();
      notificationResponse?.remove();
    };
  }, [queryClient]);

  return children;
}

async function configureNotifications(Notifications: NotificationsModule | null) {
  if (!Notifications) return;
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('assignments', {
      name: 'Inspection assignments',
      importance: Notifications.AndroidImportance.HIGH,
      vibrationPattern: [0, 250, 150, 250],
    });
  }
  const existing = await Notifications.getPermissionsAsync();
  if (!existing.granted && existing.canAskAgain) await Notifications.requestPermissionsAsync();
}

async function registerRemotePushDevice() {
  if (!['ios', 'android'].includes(Platform.OS)) return undefined;
  // Registering a push token while the preference is off would let the server
  // keep pushing to a device whose owner opted out.
  if (!areNotificationsEnabled()) return undefined;
  try {
    const Notifications = await loadNotifications();
    if (!Notifications) return undefined;
    await configureNotifications(Notifications);
    const permission = await Notifications.getPermissionsAsync();
    if (!permission.granted) return pushUnavailable('Notification permission was not granted.');
    const projectId = resolveEasProjectId(
      Constants.easConfig?.projectId,
      (Constants.expoConfig?.extra?.eas as { projectId?: unknown } | undefined)?.projectId,
    );
    if (!projectId)
      return pushUnavailable(
        'This build has no EAS project id, so Expo cannot issue a push token.',
      );
    const token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
    await requestJson('/api/v1/technician/notification-devices', {
      method: 'POST',
      body: JSON.stringify({ expoPushToken: token, platform: Platform.OS }),
    });
    await pushDeviceStorage.set(token);
    return token;
  } catch (error) {
    return pushUnavailable(error);
  }
}

/**
 * Stops the server pushing to this device, for a technician who switched
 * notifications off.
 *
 * The stored token is forgotten only once the server has agreed. Offline, it is
 * kept, and the next connection tries again -- clearing it first would leave
 * the server pushing to a phone that no longer knows it is registered.
 */
async function unregisterRemotePushDevice() {
  if (!['ios', 'android'].includes(Platform.OS)) return;
  const token = await pushDeviceStorage.get().catch(() => null);
  if (!token) return;
  try {
    await requestJson('/api/v1/technician/notification-devices', {
      method: 'DELETE',
      body: JSON.stringify({ expoPushToken: token }),
    });
    await pushDeviceStorage.clear();
  } catch (error) {
    void reportError(error, { source: 'push-unregistration' });
  }
}

/**
 * Records why this device will not receive pushes, then gives up quietly.
 *
 * Every failure here used to end at a bare `return undefined`, which is how
 * "push notifications do not work" arrived with no evidence at all: a denied
 * permission, an EAS project with no FCM credential and a rejected POST were
 * all indistinguishable, on the handset and in the backend alike. Registration
 * stays best-effort — a technician must still be able to work — but the reason
 * now reaches Diagnostics, which is the only channel they have in the field.
 */
function pushUnavailable(reason: unknown) {
  void reportError(reason, { source: 'push-registration' });
  return undefined;
}

/**
 * Copy for the events a technician has to be told about immediately.
 *
 * Only kinds that put work back in their hands. The assignment churn kinds
 * refresh the queue silently — a notification for every edit the office makes is
 * how people learn to ignore them.
 *
 * UPDATED is on this list rather than among them, because the server only ever
 * publishes it when the office adds an area to an inspection this technician is
 * already carrying. That is more rooms to walk, and someone who has finished and
 * left needs to hear about it before they drive away.
 *
 * SYNCED is deliberately absent. It is the technician's own change reaching
 * their other devices; it used to arrive as UPDATED, and told them "The office
 * added an area" after nearly every button they pressed.
 *
 * Mirrors MobilePushService.COPY on the server, which fires instead of this
 * whenever a push token is registered. The two lists must agree: a kind here and
 * not there is silent for anyone with the app closed, and the reverse is a
 * technician notified twice for one event.
 */
const NOTIFIABLE: Partial<Record<string, { title: string; body: string }>> = {
  ASSIGNED: {
    title: 'New inspection assigned',
    body: 'A new inspection is ready in your TexasRenters workspace.',
  },
  REOPENED: {
    title: 'Inspection sent back',
    body: 'The office returned an inspection to you. Open it to read why.',
  },
  EVIDENCE_REQUESTED: {
    title: 'More evidence requested',
    body: 'The office asked for more evidence on one of your areas.',
  },
  UPDATED: {
    title: 'Inspection updated',
    body: 'The office added an area to one of your inspections.',
  },
  // They may be driving to it (the office, 2026-10-07: "notify and remove").
  CANCELLED: {
    title: 'Inspection cancelled',
    body: 'One of your inspections was cancelled and is off your schedule.',
  },
};

async function notifyTechnician(kind: string, inspectionId: string, detail?: string) {
  const copy = NOTIFIABLE[kind];
  if (!copy) return;
  if (!areNotificationsEnabled()) return;
  const Notifications = await loadNotifications();
  if (!Notifications) return;
  const permission = await Notifications.getPermissionsAsync();
  if (!permission.granted) return;
  // Naming the job, as the server's push does.
  const body = kind === 'CANCELLED' && detail ? `${detail} was cancelled and is off your schedule.` : copy.body;
  await Notifications.scheduleNotificationAsync({
    content: { ...copy, body, data: { inspectionId, kind }, sound: true },
    trigger: null,
  });
}
