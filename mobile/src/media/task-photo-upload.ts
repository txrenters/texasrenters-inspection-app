import * as LegacyFileSystem from 'expo-file-system/legacy';
import { resolveApiUrl } from '@texasrenters/shared';

import { getSession } from '../auth/session';
import { environment } from '../config/environment';
import { ApiConnectionError, ApiRefusalError, SessionExpiredError } from '../storage/offline-record-cache';

export interface TaskPhotoUpload {
  taskId: string;
  /** The photograph's file on the phone. */
  uri: string;
  /** Made at the shutter and kept with the picture: a retry sends the same one. */
  idempotencyKey: string;
  mimeType?: string;
}

/**
 * Sends one photograph of a task (2026-12-08), as a multipart file upload
 * task: React Native's FormData is unreliable for file URIs, which is why a
 * room's photograph goes the same way.
 *
 * In the foreground, with the technician on the task's screen: a task has one
 * or two photographs, not a walk's worth, and it is completed straight after.
 * A failure is told apart the way `requestJson` tells it: not reached at all
 * (try again), refused by the server (its own words), or signed out.
 *
 * Answers with the task as the server now has it, unparsed.
 */
export function uploadTaskPhoto(input: TaskPhotoUpload): Promise<unknown> {
  return uploadPhotoFile(`/api/v1/technician/tasks/${encodeURIComponent(input.taskId)}/photos`, input, { idempotencyKey: input.idempotencyKey });
}

/**
 * One photograph to one of this API's own photo routes, with the fields that go beside the file. The same
 * failures, told apart the same way, whatever the photograph is of (a task's, or a work order visit's).
 */
export async function uploadPhotoFile(
  path: string,
  input: { uri: string; mimeType?: string },
  parameters: Record<string, string>,
): Promise<unknown> {
  const session = await getSession();
  if (!session) throw new SessionExpiredError();
  const baseUrl = environment.apiBaseUrls[0] ?? environment.apiBaseUrl;
  if (!baseUrl) throw new Error('The TexasRenters API URL is not configured for this app build.');

  const url = resolveApiUrl(baseUrl, path);
  let answer: { status: number; body: string } | null | undefined;
  try {
    answer = await LegacyFileSystem.createUploadTask(url, input.uri, {
      httpMethod: 'POST',
      uploadType: LegacyFileSystem.FileSystemUploadType.MULTIPART,
      fieldName: 'file',
      mimeType: input.mimeType ?? 'image/jpeg',
      parameters,
      headers: { authorization: `Bearer ${session.accessToken}` },
    }).uploadAsync();
  } catch {
    throw new ApiConnectionError('The photo could not be sent: no connection. It is still here. Try again.', 'transport');
  }
  if (!answer) throw new ApiConnectionError('The photo could not be sent: no connection. It is still here. Try again.', 'transport');

  const payload = (() => {
    try {
      return JSON.parse(answer.body || 'null') as { message?: string; code?: string } | null;
    } catch {
      return null;
    }
  })();
  if (answer.status >= 200 && answer.status < 300) return payload;
  if (answer.status === 401) throw new SessionExpiredError();
  const message = payload?.message ?? `The photo could not be sent (${answer.status}).`;
  if (answer.status >= 500)
    throw new ApiConnectionError(message, [502, 503, 504].includes(answer.status) ? 'unavailable' : 'fault');
  throw new ApiRefusalError(message, answer.status, payload?.code);
}
