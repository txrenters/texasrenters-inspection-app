import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { reportError } from '../lib/error-log';
import { repositories } from '../repositories';
import { demoStorage } from '../storage/demo-storage';
import { useDemoStore } from '../stores/demo.store';
import { RECORDINGS_FOLDER } from './local-recordings';
import {
  pathParts,
  recordedAtFromName,
  recordingPath,
  type FoundRecording,
  type RescueDependencies,
} from './recording-rescue';

/** The leftovers already said to be left alone; see `recording-rescue`. */
const NOTED_KEY = 'texasrenters-recording-rescue-noted-v1';
/** More than this and the oldest go: the list only stops a leftover being said twice. */
const MOST_NOTED = 2000;
const VIDEO_FILE = /\.(mp4|mov|m4v)$/i;

/** Every video file under the recordings folder, as `<job>/<area>/<file>`. Never throws. */
export function listRecordingFiles(): FoundRecording[] {
  if (Platform.OS === 'web') return [];
  const found: FoundRecording[] = [];
  try {
    const root = new Directory(Paths.document, RECORDINGS_FOLDER);
    if (!root.exists) return [];
    for (const job of root.list()) {
      if (!(job instanceof Directory)) continue;
      for (const area of job.list()) {
        if (!(area instanceof Directory)) continue;
        for (const entry of area.list()) {
          if (!(entry instanceof File)) continue;
          const path = recordingPath(entry.uri);
          const parts = path ? pathParts(path) : null;
          if (!path || !parts || !VIDEO_FILE.test(parts.name)) continue;
          found.push({
            uri: entry.uri,
            path,
            inspectionId: parts.inspectionId,
            roomId: parts.roomId,
            sizeBytes: entry.size,
            recordedAtMs: recordedAtFromName(parts.name) ?? entry.modificationTime ?? null,
          });
        }
      }
    }
  } catch {
    // A folder that cannot be read is skipped, not a crash at launch.
  }
  return found;
}

async function readNoted(): Promise<string[]> {
  try {
    const raw = await demoStorage.getItem(NOTED_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

async function writeNoted(paths: string[]): Promise<void> {
  try {
    await demoStorage.setItem(NOTED_KEY, JSON.stringify(paths.slice(-MOST_NOTED)));
  } catch {
    // Said again next launch at worst.
  }
}

export function phoneRescueDependencies(): RescueDependencies {
  return {
    now: () => Date.now(),
    userId: () => useDemoStore.getState().selectedUserId,
    referencedUris: () => {
      const { media, draftRecordings } = useDemoStore.getState();
      return [...media.map((item) => item.uri), ...(draftRecordings ?? []).map((item) => item.uri)];
    },
    listFiles: listRecordingFiles,
    jobsInProgress: async () => {
      const userId = useDemoStore.getState().selectedUserId;
      const page = await repositories.inspections.listPage({ statuses: ['IN_PROGRESS'], pageSize: 100 });
      return page.items
        .filter((item) => item.status === 'IN_PROGRESS' && item.assignedUserId === userId)
        .map((item) => item.id);
    },
    rooms: async (inspectionId) =>
      (await repositories.inspections.rooms(inspectionId)).map((room) => ({ id: room.id, name: room.name })),
    serverHasVideo: async (roomId) => {
      const records = await repositories.media.listForRoom(roomId);
      // `listForRoom` answers with this phone's own records when the server
      // has none or cannot be reached, so a local one means "cannot say" --
      // asked again once the phone's own take for the area has gone up.
      if (records.some((record) => record.id.startsWith('local-media-')))
        throw new Error('The area still has a take of its own waiting on this phone.');
      return records.length > 0;
    },
    send: async (media) => {
      useDemoStore.getState().saveMedia(media);
      await repositories.uploads.enqueue(media);
    },
    report: (message, inspectionId) =>
      reportError(new Error(message), {
        source: 'recording-rescue',
        ...(inspectionId ? { context: { inspectionId } } : {}),
      }),
    readNoted,
    writeNoted,
    newId: () => `local-media-recovered-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
  };
}
