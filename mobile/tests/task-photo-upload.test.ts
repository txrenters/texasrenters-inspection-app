import { uploadTaskPhoto } from '../src/media/task-photo-upload';
import { ApiConnectionError, ApiRefusalError, SessionExpiredError } from '../src/storage/offline-record-cache';

/**
 * Sending a task's photograph (2026-12-08). What the screen can do next
 * depends on telling three failures apart: not reached (the photograph stays
 * to be sent again), refused by the server (its own words, and sending it
 * again would be refused again), and signed out.
 */

const mockCreateUploadTask = jest.fn();
const mockSession = { current: { accessToken: 'token' } as { accessToken: string } | null };

jest.mock('expo-file-system/legacy', () => ({
  createUploadTask: (...args: unknown[]) => mockCreateUploadTask(...args),
  FileSystemUploadType: { MULTIPART: 1 },
}));
jest.mock('../src/auth/session', () => ({
  getSession: async () => mockSession.current,
}));
jest.mock('../src/config/environment', () => ({
  environment: { apiBaseUrls: ['https://inspection-api.example.test'], apiBaseUrl: '' },
}));

const photo = { taskId: 'task-1', uri: 'file:///task-photo.jpg', idempotencyKey: 'task-photo-abc-0000001' };
const answers = (status: number, body: unknown) =>
  mockCreateUploadTask.mockReturnValue({ uploadAsync: async () => ({ status, body: typeof body === 'string' ? body : JSON.stringify(body) }) });

beforeEach(() => {
  mockCreateUploadTask.mockReset();
  mockSession.current = { accessToken: 'token' };
});

describe('sending a task’s photograph', () => {
  it('goes to the task, as one multipart file, with its key and the session', async () => {
    answers(200, { id: 'task-1' });

    expect(await uploadTaskPhoto(photo)).toEqual({ id: 'task-1' });

    expect(mockCreateUploadTask).toHaveBeenCalledTimes(1);
    const [url, uri, options] = mockCreateUploadTask.mock.calls[0];
    expect(url).toBe('https://inspection-api.example.test/api/v1/technician/tasks/task-1/photos');
    expect(uri).toBe('file:///task-photo.jpg');
    expect(options).toMatchObject({
      httpMethod: 'POST',
      fieldName: 'file',
      mimeType: 'image/jpeg',
      parameters: { idempotencyKey: 'task-photo-abc-0000001' },
      headers: { authorization: 'Bearer token' },
    });
  });

  it('says what kind of picture it is when the camera made something else', async () => {
    answers(200, {});
    await uploadTaskPhoto({ ...photo, mimeType: 'image/heic' });
    expect(mockCreateUploadTask.mock.calls[0][2].mimeType).toBe('image/heic');
  });

  it('is a connection failure, to be sent again, when nothing answers', async () => {
    mockCreateUploadTask.mockReturnValue({
      uploadAsync: async () => {
        throw new Error('Network request failed');
      },
    });
    await expect(uploadTaskPhoto(photo)).rejects.toBeInstanceOf(ApiConnectionError);

    mockCreateUploadTask.mockReturnValue({ uploadAsync: async () => undefined });
    await expect(uploadTaskPhoto(photo)).rejects.toBeInstanceOf(ApiConnectionError);
  });

  it('is a connection failure when the server could not be reached behind the edge, or failed', async () => {
    answers(503, '<html>Bad gateway</html>');
    await expect(uploadTaskPhoto(photo)).rejects.toBeInstanceOf(ApiConnectionError);
    answers(500, { message: 'Something went wrong.' });
    await expect(uploadTaskPhoto(photo)).rejects.toThrow('Something went wrong.');
  });

  it('is a refusal, in the server’s words and with its code, when the server will not take it', async () => {
    answers(409, { message: 'This task is completed. Nothing more is added to it.', code: 'TASK_COMPLETED' });
    const refused = await uploadTaskPhoto(photo).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ApiRefusalError);
    expect(refused).toMatchObject({ status: 409, code: 'TASK_COMPLETED', message: 'This task is completed. Nothing more is added to it.' });
  });

  it('is signed out, not a failed photograph, when the session is gone', async () => {
    answers(401, { message: 'Unauthorized' });
    await expect(uploadTaskPhoto(photo)).rejects.toBeInstanceOf(SessionExpiredError);

    mockSession.current = null;
    mockCreateUploadTask.mockClear();
    await expect(uploadTaskPhoto(photo)).rejects.toBeInstanceOf(SessionExpiredError);
    // Nothing is sent without a session.
    expect(mockCreateUploadTask).not.toHaveBeenCalled();
  });
});
