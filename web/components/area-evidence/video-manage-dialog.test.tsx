import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { VideoManageDialog } from './VideoManageDialog';

/**
 * The office removes a room's video, or uploads another in its place
 * (2026-12-15). Ids, names and files invented.
 */

const remove = vi.hoisted(() => ({ mutateAsync: vi.fn(), isPending: false }));
const session = vi.hoisted(() => ({ mutateAsync: vi.fn(), isPending: false }));
vi.mock('@/lib/queries', () => ({
  keys: {
    areaEvidence: (id: string, areaId: string) => ['area', id, areaId],
    areaEvidenceSummary: (id: string) => ['area', id],
  },
  useAdminMutations: () => ({ removeVideo: remove, replaceVideoSession: session }),
}));
const upload = vi.hoisted(() => ({ sendVideo: vi.fn(), videoDuration: vi.fn() }));
vi.mock('@/lib/office-video-upload', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendVideo: upload.sendVideo,
  videoDuration: upload.videoDuration,
}));

const VIDEO = { id: 'video-1', title: 'Primary recording' };
const open = (mode: 'remove' | 'replace', onDone = vi.fn()) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <VideoManageDialog
        areaId="area-kitchen"
        inspectionId="insp-1"
        mode={mode}
        onCancel={vi.fn()}
        onDone={onDone}
        video={VIDEO}
      />
    </QueryClientProvider>,
  );

beforeEach(() => {
  remove.mutateAsync.mockReset().mockResolvedValue({ removed: true });
  session.mutateAsync.mockReset();
  upload.sendVideo.mockReset().mockResolvedValue(undefined);
  upload.videoDuration.mockReset().mockResolvedValue(95.4);
});

describe('removing a video', () => {
  it('needs a reason, says the video is kept, and closes once the server took it off', async () => {
    const onDone = vi.fn();
    open('remove', onDone);

    expect(screen.getByText(/The original video is kept/)).toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Remove video' });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: '  Recorded in the wrong unit. ' } });
    fireEvent.click(button);

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(remove.mutateAsync).toHaveBeenCalledWith({
      id: 'insp-1',
      areaId: 'area-kitchen',
      videoId: 'video-1',
      reason: 'Recorded in the wrong unit.',
    });
  });

  it('says what went wrong and stays open', async () => {
    remove.mutateAsync.mockRejectedValue(new Error('This video was already removed.'));
    const onDone = vi.fn();
    open('remove', onDone);
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Wrong unit.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove video' }));

    expect(await screen.findByText('This video was already removed.')).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe('replacing a video', () => {
  const file = new File(['x'.repeat(64)], 'kitchen.mov', { type: 'video/quicktime' });

  it('asks for an upload link, then sends the file straight to it', async () => {
    session.mutateAsync.mockResolvedValue({
      videoId: 'video-2',
      streamUid: 'uid-new',
      uploadUrl: 'https://upload.example/tus/new',
      uploaded: false,
      expiresAt: null,
    });
    const onDone = vi.fn();
    open('replace', onDone);

    fireEvent.change(screen.getByLabelText('New video'), { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'The first take has no sound.' } });
    const button = screen.getByRole('button', { name: 'Replace video' });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(session.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'insp-1',
        videoId: 'video-1',
        reason: 'The first take has no sound.',
        filename: 'kitchen.mov',
        mimeType: 'video/quicktime',
        fileSize: 64,
        durationSeconds: 95,
        idempotencyKey: expect.any(String),
      }),
    );
    expect(upload.sendVideo).toHaveBeenCalledWith('https://upload.example/tus/new', file, expect.any(Function), expect.any(AbortSignal));
  });

  it('does not send again what the video service already has', async () => {
    session.mutateAsync.mockResolvedValue({ videoId: 'video-2', streamUid: 'uid-new', uploadUrl: null, uploaded: true, expiresAt: null });
    const onDone = vi.fn();
    open('replace', onDone);
    fireEvent.change(screen.getByLabelText('New video'), { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'No sound.' } });
    const button = screen.getByRole('button', { name: 'Replace video' });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(upload.sendVideo).not.toHaveBeenCalled();
  });

  it('refuses a file that is not an MP4 or MOV, or runs too long', async () => {
    open('replace');
    fireEvent.change(screen.getByLabelText('New video'), {
      target: { files: [new File(['x'], 'clip.webm', { type: 'video/webm' })] },
    });
    expect(await screen.findByText('Choose an MP4 or MOV video.')).toBeInTheDocument();

    upload.videoDuration.mockResolvedValue(45 * 60);
    fireEvent.change(screen.getByLabelText('New video'), { target: { files: [file] } });
    expect(await screen.findByText('That video is longer than 30 minutes.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Replace video' })).toBeDisabled();
  });
});
