import { MOST_TASK_PHOTOS, TASK_BLOCKER_WORDS, resolveApiUrl, taskBlocker, type TaskPhoto } from '@texasrenters/shared';
import * as ImagePicker from 'expo-image-picker';
import { Stack, useLocalSearchParams } from 'expo-router';
import { CameraIcon, CheckCircle2Icon, ClockIcon, MapPinIcon } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { Image, ScrollView, Text, View } from 'react-native';

import { HomeButton } from '@/src/components/HomeButton';
import { Button, Card } from '@/src/components/ui';
import { DetailSkeleton } from '@/src/components/ui/Skeleton';
import { getSession } from '@/src/auth/session';
import { environment } from '@/src/config/environment';
import { useTaskActions, useTaskHeldStart, useTechnicianTask } from '@/src/features/queries';
import { useSecondNow } from '@/src/features/useSecondNow';
import { registerIcons } from '@/src/lib/icons';
import { BelowHeader } from '@/src/lib/native-header';
import { downscaleForUpload } from '@/src/media/downscale';
import type { TaskPhotoToSend } from '@/src/repositories/contracts';
import { ApiConnectionError, ApiRefusalError } from '@/src/storage/offline-record-cache';
import { dayHeading, texasToday } from '@/src/utils/job-day';
import { formatTimer, formatWorked } from '@/src/utils/job-clock';
import { newTaskPhotoKey, taskElapsed, taskRunning, taskTime, taskWhen, withHeldStart } from '@/src/utils/task-clock';

registerIcons(CameraIcon, CheckCircle2Icon, ClockIcon, MapPinIcon);

/**
 * A task from the Schedule (2026-12-08). The office: "we should be able to add
 * task too ... property is optional on this task, it requires a photo evidence
 * on this task too, add an option to track time too ... when enable it should
 * be the same as the regular job time tracking".
 *
 * What it is and where, then the three things to do, in order: Start it, when
 * its time is tracked; take a photograph of the work; Complete it. The button
 * for the next of those is the screen's one primary button, and Complete says
 * what is still missing rather than being refused by the server.
 *
 * - **Start** answers on the tap. Its time is kept on the phone before it is
 *   sent, so with no signal the clock still runs from when the work began.
 * - **A photograph** is taken with the phone's camera here, on the task: it is
 *   the proof the work was done, so it is not picked out of a camera roll. It
 *   is sent at once, and one that could not be sent stays on the screen to
 *   send again -- as the same photograph, not a second one.
 * - **Complete** needs a signal: the photograph has to be with the office for
 *   the task to be done. The time it is pressed is the time recorded.
 */

const header = <Stack.Screen options={{ title: 'Task', headerRight: () => <HomeButton /> }} />;

const words = (caught: unknown, fallback: string) => (caught instanceof Error && caught.message ? caught.message : fallback);

/** The session's token as request headers, for a photograph the API serves only to whose task it is. */
function useSessionHeaders(): Record<string, string> | null {
  const [headers, setHeaders] = useState<Record<string, string> | null>(null);
  useEffect(() => {
    let gone = false;
    getSession().then(
      (session) => {
        if (!gone && session) setHeaders({ authorization: `Bearer ${session.accessToken}` });
      },
      () => undefined,
    );
    return () => {
      gone = true;
    };
  }, []);
  return headers;
}

/** One photograph the office already has, read from this app's own storage. */
function SentPhoto({ taskId, photo, number, headers }: { taskId: string; photo: TaskPhoto; number: number; headers: Record<string, string> | null }) {
  const [failed, setFailed] = useState(false);
  const baseUrl = environment.apiBaseUrls[0] ?? environment.apiBaseUrl;
  const label = `Photo ${number}${photo.takenBy ? `, by ${photo.takenBy}` : ''}${taskTime(photo.takenAt) ? `, ${taskTime(photo.takenAt)}` : ''}`;
  const shown = baseUrl && headers && !failed;
  return (
    <View accessibilityLabel={label} accessibilityRole="image" accessible className="h-24 w-24 items-center justify-center overflow-hidden rounded-xl bg-muted">
      {shown ? (
        <Image
          className="h-24 w-24"
          onError={() => setFailed(true)}
          resizeMode="cover"
          source={{
            uri: resolveApiUrl(baseUrl, `/api/v1/technician/tasks/${encodeURIComponent(taskId)}/photos/${encodeURIComponent(photo.id)}/content`),
            headers,
          }}
        />
      ) : (
        // Sent and kept, whether or not it can be drawn here: with no signal, or in the demo.
        <CheckCircle2Icon size={22} className="text-chart-3" />
      )}
    </View>
  );
}

export default function TaskScreen() {
  const { id = '' } = useLocalSearchParams<{ id: string }>();
  const query = useTechnicianTask(id);
  const held = useTaskHeldStart(id);
  const actions = useTaskActions(id);
  const headers = useSessionHeaders();
  const [problem, setProblem] = useState<string | null>(null);
  /** A photograph taken and not yet with the office: shown at once, and sent again as itself. */
  const [waiting, setWaiting] = useState<TaskPhotoToSend | null>(null);
  const [openingCamera, setOpeningCamera] = useState(false);
  /** When Complete was first pressed, kept for a retry after a dropped connection. */
  const completedAt = useRef<string | null>(null);

  const task = query.data ? withHeldStart(query.data, held.data) : null;
  const running = task ? taskRunning(task) : false;
  const now = useSecondNow(running);

  // A Start kept with no signal goes by itself when the task is opened again. Once a visit: no loop on a dead line.
  const heldStart = held.data ?? null;
  const triedHeld = useRef(false);
  const sendHeld = actions.sendHeld.mutate;
  useEffect(() => {
    if (!heldStart || triedHeld.current) return;
    triedHeld.current = true;
    sendHeld();
  }, [heldStart, sendHeld]);

  if (!task) {
    return (
      <BelowHeader className="bg-background">
        {header}
        {query.isError ? (
          <View className="gap-3 p-5">
            <Text accessibilityRole="alert" className="text-sm text-foreground">
              {query.error instanceof ApiRefusalError ? query.error.message : 'The task could not be loaded. It needs a signal the first time.'}
            </Text>
            <Button label="Try again" onPress={() => void query.refetch()} variant="secondary" />
          </View>
        ) : (
          <DetailSkeleton sections={2} />
        )}
      </BelowHeader>
    );
  }

  const done = Boolean(task.completedAt);
  const elapsed = taskElapsed(task, now);
  const blocker = taskBlocker(task);
  const unsentStart = Boolean(heldStart) && !query.data?.startedAt;
  const busy = actions.start.isPending || actions.addPhoto.isPending || actions.complete.isPending || openingCamera;
  const full = task.photos.length >= MOST_TASK_PHOTOS;

  const start = () => {
    setProblem(null);
    actions.start.mutate(new Date().toISOString(), {
      // Not reached is not a failure: the Start is kept, the clock runs, and the screen says it has not gone yet.
      onError: (caught) => {
        if (!(caught instanceof ApiConnectionError)) setProblem(words(caught, 'It could not be started.'));
      },
    });
  };

  const send = (photo: TaskPhotoToSend) => {
    setProblem(null);
    setWaiting(photo);
    actions.addPhoto.mutate(photo, {
      onSuccess: () => setWaiting(null),
      onError: (caught) => {
        // Refused for good: sending it again would be refused again.
        if (caught instanceof ApiRefusalError) setWaiting(null);
        setProblem(words(caught, 'The photo could not be sent.'));
      },
    });
  };

  const takePhoto = async () => {
    setProblem(null);
    setOpeningCamera(true);
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        setProblem('Allow the camera for TexasRenters Inspect in the phone’s Settings, then take the photo.');
        return;
      }
      const taken = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.82, exif: false });
      const asset = taken.canceled ? null : taken.assets[0];
      if (!asset) return;
      const small = await downscaleForUpload({ uri: asset.uri, width: asset.width, height: asset.height });
      // Re-encoded as a JPEG when it was brought down in size; otherwise what the camera made.
      send({ uri: small.uri, idempotencyKey: newTaskPhotoKey(), mimeType: small.uri === asset.uri ? (asset.mimeType ?? 'image/jpeg') : 'image/jpeg' });
    } catch (caught) {
      setProblem(words(caught, 'The camera could not be opened.'));
    } finally {
      setOpeningCamera(false);
    }
  };

  const complete = () => {
    setProblem(null);
    completedAt.current ??= new Date().toISOString();
    actions.complete.mutate(completedAt.current, {
      onError: (caught) => {
        // Only a dropped connection keeps the time: after a refusal the work is not finished yet.
        if (!(caught instanceof ApiConnectionError)) completedAt.current = null;
        setProblem(words(caught, 'It could not be completed.'));
      },
    });
  };

  const today = texasToday();
  const next: 'start' | 'photo' | 'complete' = blocker === 'START_FIRST' ? 'start' : blocker === 'PHOTO_NEEDED' ? 'photo' : 'complete';

  return (
    <BelowHeader className="bg-background">
      {header}
      <ScrollView contentContainerStyle={{ gap: 20, paddingBottom: 40, paddingTop: 8 }} contentInsetAdjustmentBehavior="automatic">
        <View className="mx-5 gap-2">
          <Text accessibilityRole="header" className="text-xl font-bold text-foreground">
            {task.title}
          </Text>
          <View className="flex-row items-center gap-1.5">
            <ClockIcon size={14} className="text-muted-foreground" />
            <Text className="text-sm text-muted-foreground">
              {dayHeading(task.date, today)} · {taskWhen(task)}
            </Text>
          </View>
          {task.address ? (
            <View className="flex-row items-start gap-1.5">
              <MapPinIcon size={14} className="mt-0.5 text-muted-foreground" />
              <Text className="flex-1 text-sm text-muted-foreground" selectable>
                {task.address}
              </Text>
            </View>
          ) : null}
          {/* Everyone it is for, when it is more than the one reading it. */}
          {task.team.length > 1 ? <Text className="text-sm text-muted-foreground">For {task.team.join(', ')}</Text> : null}
        </View>

        {done ? (
          <View accessibilityRole="summary" className="mx-5 flex-row items-center gap-2 rounded-xl bg-chart-3/15 p-3">
            <CheckCircle2Icon size={18} className="text-chart-3" />
            <Text className="flex-1 text-sm font-semibold text-chart-3">
              Completed{taskTime(task.completedAt) ? ` ${taskTime(task.completedAt)}` : ''}
              {elapsed !== null ? ` · took ${formatWorked(elapsed / 60_000)}` : ''}
            </Text>
          </View>
        ) : null}

        {task.details ? (
          <Card className="mx-5 gap-1.5">
            <Text className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Instructions</Text>
            <Text className="text-base leading-relaxed text-foreground" selectable>
              {task.details}
            </Text>
          </Card>
        ) : null}

        {task.trackTime && !done ? (
          <Card className="mx-5 gap-3">
            <Text className="text-base font-semibold text-foreground">Time</Text>
            {elapsed === null ? (
              <>
                <Text className="text-sm text-muted-foreground">The office asked for this task’s time. Start it when you begin.</Text>
                <Button busy={actions.start.isPending} busyLabel="Starting…" disabled={busy} label="Start task" onPress={start} variant={next === 'start' ? 'primary' : 'secondary'} />
              </>
            ) : (
              <>
                <View
                  accessibilityLabel={`Timer running, ${formatWorked(elapsed / 60_000)} so far`}
                  className="flex-row items-center gap-2 self-start rounded-full bg-chart-2/15 px-3 py-1.5"
                >
                  <ClockIcon size={16} className="text-chart-2" />
                  {/* Tabular digits, so the tracker does not jitter as the seconds change. */}
                  <Text className="text-base font-bold text-chart-2" style={{ fontVariant: ['tabular-nums'] }}>
                    {formatTimer(elapsed)}
                  </Text>
                </View>
                <Text className="text-sm text-muted-foreground">Started {taskTime(task.startedAt)}. It stops when you complete the task.</Text>
                {unsentStart ? (
                  <View className="gap-2 rounded-xl bg-chart-4/10 p-3">
                    <Text className="text-sm text-foreground">
                      Not with the office yet: there was no signal. The time is kept on this phone and goes with the photo.
                    </Text>
                    <Button busy={actions.sendHeld.isPending} busyLabel="Sending…" label="Send it now" onPress={() => actions.sendHeld.mutate()} variant="ghost" />
                  </View>
                ) : null}
              </>
            )}
          </Card>
        ) : null}

        <Card className="mx-5 gap-3">
          <View className="gap-1">
            <Text className="text-base font-semibold text-foreground">Photos</Text>
            {task.photoRequired && !done ? (
              <Text className="text-sm text-muted-foreground">This task needs a photo of the work before it is completed.</Text>
            ) : null}
          </View>
          {task.photos.length || waiting ? (
            <View className="flex-row flex-wrap gap-2">
              {task.photos.map((photo, index) => (
                <SentPhoto headers={headers} key={photo.id} number={index + 1} photo={photo} taskId={task.id} />
              ))}
              {waiting ? (
                <View accessibilityLabel={actions.addPhoto.isPending ? 'A photo, sending' : 'A photo, not sent'} accessible className="h-24 w-24 overflow-hidden rounded-xl bg-muted">
                  <Image className="h-24 w-24 opacity-60" resizeMode="cover" source={{ uri: waiting.uri }} />
                </View>
              ) : null}
            </View>
          ) : (
            <Text className="text-sm text-muted-foreground">{done ? 'None were taken.' : 'None yet.'}</Text>
          )}
          {waiting && !actions.addPhoto.isPending ? (
            <Button label="Send the photo again" onPress={() => send(waiting)} variant="primary" />
          ) : null}
          {!done && !waiting ? (
            <Button
              busy={openingCamera || actions.addPhoto.isPending}
              busyLabel={actions.addPhoto.isPending ? 'Sending the photo…' : 'Opening the camera…'}
              disabled={busy || full}
              icon={<CameraIcon size={18} className={next === 'photo' ? 'text-primary-foreground' : 'text-foreground'} />}
              label={task.photos.length ? 'Take another photo' : 'Take a photo'}
              onPress={() => void takePhoto()}
              variant={next === 'photo' ? 'primary' : 'secondary'}
            />
          ) : null}
          {waiting && actions.addPhoto.isPending ? <Text className="text-sm text-muted-foreground">Sending the photo…</Text> : null}
          {full && !done ? <Text className="text-xs text-muted-foreground">A task holds at most {MOST_TASK_PHOTOS} photos.</Text> : null}
        </Card>

        {problem ? (
          <View className="mx-5 rounded-xl border border-destructive/20 bg-destructive/10 p-3">
            <Text accessibilityRole="alert" className="text-sm text-destructive">
              {problem}
            </Text>
          </View>
        ) : null}

        {!done ? (
          <View className="mx-5 gap-2">
            <Button
              busy={actions.complete.isPending}
              busyLabel="Completing…"
              disabled={busy || blocker !== null || waiting !== null}
              label="Complete task"
              onPress={complete}
              variant={next === 'complete' ? 'primary' : 'secondary'}
            />
            {blocker ? (
              <Text className="text-center text-sm text-muted-foreground">{TASK_BLOCKER_WORDS[blocker]}</Text>
            ) : waiting ? (
              <Text className="text-center text-sm text-muted-foreground">The photo has to be sent first.</Text>
            ) : null}
          </View>
        ) : null}
      </ScrollView>
    </BelowHeader>
  );
}
