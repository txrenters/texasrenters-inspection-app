import type { VisitNotes } from '@texasrenters/shared';
import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { VisitWorkNotes } from './visit-work-notes';

/** A work order's notes and photographs from the phone, on the job's page. Everything here is invented. */

const read = vi.hoisted(() => ({ answer: { data: undefined, isError: false } as { data?: VisitNotes; isError: boolean } }));
const photos = vi.hoisted(() => ({ load: vi.fn() }));

vi.mock('@/lib/visit-notes', () => ({
  useVisitNotes: () => read.answer,
  visitPhotoPath: (inspectionId: string, photoId: string) => `/visit/${inspectionId}/photo/${photoId}`,
}));
vi.mock('@/components/area-evidence/photo-cache', () => ({
  cachedThumbnail: () => null,
  loadThumbnail: (path: string) => photos.load(path),
}));

const NOTES: VisitNotes = {
  notes: [
    {
      id: 'n1',
      text: 'Tap was leaking at the base.',
      createdAt: '2026-12-28T15:41:00.000Z',
      by: 'Earl Test',
      photos: [{ id: 'p1', stage: 'BEFORE', createdAt: '2026-12-28T15:41:00.000Z' }],
    },
    { id: 'n2', text: '', createdAt: '2026-12-28T16:20:00.000Z', by: null, photos: [{ id: 'p2', stage: 'AFTER', createdAt: '2026-12-28T16:20:00.000Z' }] },
  ],
};

beforeEach(() => {
  read.answer = { data: undefined, isError: false };
  photos.load.mockReset().mockImplementation((path: string) => Promise.resolve(`blob:${path}`));
});

describe("a work order's notes from the visit", () => {
  it('draws nothing for a visit with none', () => {
    read.answer = { data: { notes: [] }, isError: false };
    const { container } = render(<VisitWorkNotes inspectionId="insp-1" />);
    expect(container).toBeEmptyDOMElement();
    expect(photos.load).not.toHaveBeenCalled();
  });

  it('lists each entry with who wrote it, its words, and its photographs by stage, each asked for once', async () => {
    read.answer = { data: NOTES, isError: false };
    render(<VisitWorkNotes inspectionId="insp-1" />);
    const section = screen.getByRole('region', { name: 'On the visit' });
    const entries = within(section).getAllByRole('listitem');
    expect(entries).toHaveLength(2);
    expect(within(entries[0]!).getByText('Tap was leaking at the base.')).toBeInTheDocument();
    expect(within(entries[0]!).getByText(/Earl Test/)).toBeInTheDocument();
    expect(await within(entries[0]!).findByAltText(/^Before photo/)).toHaveAttribute('src', 'blob:/visit/insp-1/photo/p1');
    expect(await within(entries[1]!).findByAltText(/^After photo/)).toHaveAttribute('src', 'blob:/visit/insp-1/photo/p2');
    expect(photos.load).toHaveBeenCalledTimes(2);
  });

  it('says so when the notes could not be read, and when a photograph cannot be shown', async () => {
    read.answer = { data: undefined, isError: true };
    const failed = render(<VisitWorkNotes inspectionId="insp-1" />);
    expect(screen.getByText(/could not be read/)).toBeInTheDocument();
    failed.unmount();

    photos.load.mockRejectedValue(new Error('gone'));
    read.answer = { data: NOTES, isError: false };
    render(<VisitWorkNotes inspectionId="insp-1" />);
    expect(await screen.findAllByRole('img', { name: /could not be shown/ })).toHaveLength(2);
  });
});
