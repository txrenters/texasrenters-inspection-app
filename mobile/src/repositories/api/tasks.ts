import type { TechnicianTask, TechnicianTasks } from '@texasrenters/shared';

import { uploadTaskPhoto } from '../../media/task-photo-upload';
import { ApiRefusalError } from '../../storage/offline-record-cache';
import { dropHeldTaskStart, holdTaskStart, readHeldTaskStart } from '../../storage/task-starts';
import type { TaskPhotoToSend, TaskRepository } from '../contracts';
import { requestJson } from './repositories';
import { technicianTaskSchema, technicianTasksSchema } from './tasks-schema';

const LIST = '/api/v1/technician/tasks';
const path = (taskId: string) => `${LIST}/${encodeURIComponent(taskId)}`;

/**
 * The Schedule's tasks on the phone (2026-12-08). There is no technician in
 * these paths or bodies: the server reads who is asking from the session, and
 * a task that is not theirs is not there.
 *
 * Each of these is one request to this app's own API. None reaches Jobber or a
 * billed provider, and a photograph is one stored file.
 *
 * **Start is kept before it is sent.** Its time is written to the phone first,
 * so the clock begins on the tap with no signal, and it is sent with that time
 * when there is one -- by itself when the task is opened again, and before a
 * photograph or Completed, which the server would otherwise refuse as not
 * started. A Start the server refuses for good is let go.
 */
export class ApiTaskRepository implements TaskRepository {
  async forDay(day: string): Promise<TechnicianTasks> {
    try {
      return technicianTasksSchema.parse(await requestJson(`${LIST}?date=${encodeURIComponent(day)}`));
    } catch (error) {
      // A server from before tasks reached the phone has no such route: there are none to show.
      if (error instanceof ApiRefusalError && error.status === 404) return { date: day, tasks: [] };
      throw error;
    }
  }

  async one(taskId: string): Promise<TechnicianTask> {
    return technicianTaskSchema.parse(await requestJson(path(taskId)));
  }

  async start(taskId: string, at: string): Promise<TechnicianTask> {
    // The first Start kept for it is the one sent, however many times it is tapped.
    return this.sendStart(taskId, await holdTaskStart(taskId, at));
  }

  heldStart(taskId: string): Promise<string | null> {
    return readHeldTaskStart(taskId);
  }

  async sendHeldStart(taskId: string): Promise<TechnicianTask | null> {
    const held = await readHeldTaskStart(taskId);
    return held ? this.sendStart(taskId, held) : null;
  }

  async addPhoto(taskId: string, photo: TaskPhotoToSend): Promise<TechnicianTask> {
    await this.sendHeldStart(taskId);
    return technicianTaskSchema.parse(await uploadTaskPhoto({ taskId, ...photo }));
  }

  async complete(taskId: string, at: string): Promise<TechnicianTask> {
    await this.sendHeldStart(taskId);
    return this.post(taskId, 'complete', at);
  }

  private async sendStart(taskId: string, at: string): Promise<TechnicianTask> {
    try {
      const task = await this.post(taskId, 'start', at);
      await dropHeldTaskStart(taskId);
      return task;
    } catch (error) {
      // Refused for good -- the office completed it, took it off, or gave it to somebody else.
      if (error instanceof ApiRefusalError) await dropHeldTaskStart(taskId);
      throw error;
    }
  }

  private async post(taskId: string, action: 'start' | 'complete', at: string): Promise<TechnicianTask> {
    return technicianTaskSchema.parse(
      await requestJson(`${path(taskId)}/${action}`, { method: 'POST', body: JSON.stringify({ at }) }),
    );
  }
}
