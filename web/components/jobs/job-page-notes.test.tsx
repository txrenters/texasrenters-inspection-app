import type { JobPageNote, JobberNote } from '@texasrenters/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The Notes card of a Jobber job's page, as Jobber's own (the office,
 * 2026-12-28: "can we add a note add icon here the same as jobber? if empty
 * ... if there is note existing"). Everything invented.
 */

const BASE = '/api/v1/admin/job-page-notes';
const server = vi.hoisted(() => ({
  notes: [] as unknown[],
  calls: [] as Array<{ path: string; method: string; body?: unknown; file?: string }>,
  refuseFiles: false,
}));
const permissions = vi.hoisted(() => ({ granted: new Set<string>() }));
const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('@/lib/auth', () => ({
  usePermissions: () => ({ has: (name: string) => permissions.granted.has(name) }),
  useAuth: () => ({ profile: { id: 'me' } }),
}));
vi.mock('sonner', () => ({ toast: toasts }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  api: async (path: string, init: { method?: string; body?: string | FormData } = {}) => {
    const method = init.method ?? 'GET';
    if (init.body instanceof FormData) {
      server.calls.push({ path, method, file: (init.body.get('file') as File).name });
      if (server.refuseFiles) throw new Error('A file is a photo (JPG, PNG, HEIC) or a PDF.');
      return {};
    }
    server.calls.push({ path, method, ...(init.body ? { body: JSON.parse(init.body) } : {}) });
    if (method === 'GET') return { jobberJobId: 'job/1+', notes: server.notes };
    if (method === 'POST') {
      const made = own({ id: 'note-new', text: (JSON.parse(init.body as string) as { text: string }).text });
      server.notes = [made, ...server.notes];
      return made;
    }
    return { id: 'x', removed: true };
  },
}));

const { JobPageNotes } = await import('./job-page-notes');

const own = (over: Partial<JobPageNote> = {}): JobPageNote => ({
  id: 'note-1',
  text: 'Gate code is on file.',
  author: { id: 'me', name: 'Office Person' },
  createdAt: '2026-12-28T15:00:00.000Z',
  editedAt: null,
  files: [],
  ...over,
});
const theirs = (message: string): JobberNote => ({ message, author: 'Kevin Sample', createdAt: '2026-12-22T16:49:00.000Z', files: [] }) as JobberNote;

function mount(jobberNotes: JobberNote[] = []): ReturnType<typeof render> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const card: ReactElement = (
    <QueryClientProvider client={client}>
      <JobPageNotes filesUnread={false} inJobber={() => null} jobberJobId="job/1+" jobberNotes={jobberNotes} jobberTotal={jobberNotes.length} />
    </QueryClientProvider>
  );
  return render(card);
}

beforeEach(() => {
  server.notes = [];
  server.calls = [];
  server.refuseFiles = false;
  permissions.granted = new Set(['inspections:read', 'inspections:manage']);
  toasts.error.mockClear();
});

describe('the Notes card with no note on the job', () => {
  it("is Jobber's box with a plus and its words, which opens the box to write in", async () => {
    mount();
    const plus = await screen.findByRole('button', { name: 'Add a note' });
    expect(within(plus).getByText('Leave an internal note for yourself or a team member')).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'New note' })).toBeNull();

    fireEvent.click(plus);
    const form = screen.getByRole('form', { name: 'New note' });
    expect(within(form).getByRole('button', { name: 'Attach Files and Photos' })).toBeTruthy();
    // Nothing to save yet; Cancel shuts it again.
    expect((within(form).getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Add a note' })).toBeTruthy();
  });

  it('says there is none, with no plus, for an account that may not write', async () => {
    permissions.granted = new Set(['inspections:read']);
    mount();
    expect(await screen.findByText('No notes on this job.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add a note' })).toBeNull();
  });

  it('saves what was written to this app, for the job named, and shows it', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a note' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Note' }), { target: { value: 'Part ordered.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(server.calls.some((call) => call.method === 'POST')).toBe(true));
    const sent = server.calls.find((call) => call.method === 'POST')!;
    // Jobber's id travels whole: its "/" and "+" encoded.
    expect(sent.path).toBe(`${BASE}?jobberJobId=job%2F1%2B`);
    expect(sent.body).toEqual({ text: 'Part ordered.' });
    expect(await screen.findByText('Part ordered.')).toBeTruthy();
  });
});

describe('the Notes card with notes on the job', () => {
  it("keeps the box to write in at the top, then this app's notes, then Jobber's", async () => {
    server.notes = [own()];
    mount([theirs('Board replaced and tested.')]);
    await screen.findByText('Gate code is on file.');

    expect(screen.getByRole('form', { name: 'New note' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add a note' })).toBeNull();
    const here = screen.getByRole('list', { name: 'Notes written here' });
    expect(within(here).getByText('Office Person')).toBeTruthy();
    expect(screen.getByText('Board replaced and tested.')).toBeTruthy();
    expect(screen.getByText('Kevin Sample')).toBeTruthy();
    expect(here.compareDocumentPosition(screen.getByText('Board replaced and tested.')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('has the box to write in over notes that are only Jobber’s', async () => {
    mount([theirs('Board replaced and tested.')]);
    expect(await screen.findByRole('form', { name: 'New note' })).toBeTruthy();
    expect(screen.queryByText('No notes on this job.')).toBeNull();
  });

  it('gives the pencil to the writer alone', async () => {
    server.notes = [own(), own({ id: 'note-2', text: 'Somebody else wrote this.', author: { id: 'other', name: 'Ada Lane' } })];
    mount();
    await screen.findByText('Somebody else wrote this.');
    expect(screen.getAllByRole('button', { name: 'Edit note' })).toHaveLength(1);
  });

  it('changes a note, and deletes it only once asked twice', async () => {
    server.notes = [own()];
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit note' }));
    const form = screen.getByRole('form', { name: 'Edit note' });
    fireEvent.change(within(form).getByRole('textbox', { name: 'Note' }), { target: { value: 'Gate code changed.' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(server.calls.find((call) => call.method === 'PUT')).toEqual({ path: `${BASE}/note-1`, method: 'PUT', body: { text: 'Gate code changed.' } }));

    fireEvent.click(await screen.findByRole('button', { name: 'Edit note' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(server.calls.some((call) => call.method === 'DELETE')).toBe(false);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete note' }));
    await waitFor(() => expect(server.calls.find((call) => call.method === 'DELETE')?.path).toBe(`${BASE}/note-1`));
  });
});

describe('files on a new note', () => {
  const photo = (name: string, size = 10) => new File([new Uint8Array(size)], name, { type: 'image/jpeg' });

  it('are sent one at a time after the note, to the note just made', async () => {
    server.notes = [own()];
    mount();
    const form = await screen.findByRole('form', { name: 'New note' });
    fireEvent.change(within(form).getByLabelText('Files and photos'), { target: { files: [photo('panel.jpg'), photo('label.jpg')] } });
    expect(within(within(form).getByRole('list', { name: 'Files to attach' })).getAllByRole('listitem')).toHaveLength(2);
    fireEvent.click(within(form).getByRole('button', { name: 'Remove label.jpg' }));
    fireEvent.change(within(form).getByRole('textbox', { name: 'Note' }), { target: { value: 'Photo of the panel.' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(server.calls.some((call) => call.file)).toBe(true));
    const writes = server.calls.filter((call) => call.method === 'POST');
    expect(writes.map((call) => call.file ?? 'note')).toEqual(['note', 'panel.jpg']);
    expect(writes[1]!.path).toBe(`${BASE}/note-new/files`);
  });

  it('too big or too many are said before anything is sent', async () => {
    server.notes = [own()];
    mount();
    const form = await screen.findByRole('form', { name: 'New note' });
    fireEvent.change(within(form).getByRole('textbox', { name: 'Note' }), { target: { value: 'Big one.' } });
    fireEvent.change(within(form).getByLabelText('Files and photos'), { target: { files: [photo('huge.jpg', 10 * 1024 * 1024 + 1)] } });
    expect(within(form).getByRole('alert').textContent).toContain('at most 10 MB');
    expect((within(form).getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    expect(server.calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('refused by the server leave the note saved, and say so', async () => {
    server.notes = [own()];
    server.refuseFiles = true;
    mount();
    const form = await screen.findByRole('form', { name: 'New note' });
    fireEvent.change(within(form).getByLabelText('Files and photos'), { target: { files: [photo('panel.jpg')] } });
    fireEvent.change(within(form).getByRole('textbox', { name: 'Note' }), { target: { value: 'With a photo.' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(toasts.error).toHaveBeenCalled());
    expect(toasts.error.mock.calls[0]![0]).toBe('The note was saved, but a file was not');
    expect(await screen.findByText('With a photo.')).toBeTruthy();
  });
});
