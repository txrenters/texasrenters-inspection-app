import type { JobberNote } from '@texasrenters/shared';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { JobberNotes } from './jobber-notes';

/**
 * A visit's notes drawn as Jobber's own Notes tab draws them (the office,
 * 2026-12-18, with the two windows side by side: "make jobber and the
 * inspection app the same as possible"): who wrote each, when in Texas, its
 * words, and its own pictures in a row with the rest behind "+N". Invented.
 */

const picture = (name: string) => ({
  name,
  contentType: 'image/jpeg',
  url: `https://files.example.test/${name}`,
  createdAt: null,
});
const NOTES: JobberNote[] = [
  {
    message: 'Painting complete',
    // 10:57 PM on Dec 17 in Texas; already Dec 18 in UTC.
    createdAt: '2026-12-18T04:57:00Z',
    author: 'Ada Example',
    files: Array.from({ length: 16 }, (_, index) => picture(`paint-${index + 1}.jpg`)),
  },
  {
    message: '',
    createdAt: '2026-12-11T01:00:00Z',
    author: 'Zoe Example',
    files: [picture('bins-1.jpg'), picture('bins-2.jpg')],
  },
];
const draw = (most?: number) =>
  render(
    <JobberNotes
      cards
      empty="No notes"
      filesUnread={false}
      inJobber={(words) => <a href="https://jobber.example.test">{words}</a>}
      most={most}
      notes={NOTES}
      total={1}
    />,
  );

describe("a visit's notes", () => {
  it('names who wrote each and when on the Texas clock, and keeps a note of pictures alone', () => {
    draw();
    const [paint, bins] = within(screen.getByRole('list', { name: 'Notes' }))
      .getAllByRole('listitem')
      .filter((item) => item.parentElement?.getAttribute('aria-label') === 'Notes');
    expect(paint!.textContent).toContain('Ada Example');
    // The day it was written in Texas, not the day it already was in UTC.
    expect(paint!.textContent).toContain('Dec 17, 2026, 10:57 PM');
    expect(paint!.textContent).toContain('Painting complete');
    expect(bins!.textContent).toContain('Zoe Example');
    expect(within(bins!).getAllByRole('img')).toHaveLength(2);
    // Every note Jobber has is here: nothing is said to be missing.
    expect(screen.queryByText(/notes shown/)).toBeNull();
  });

  it('shows a row of a note’s pictures with the rest behind "+N", and all of them on a press', () => {
    draw(8);
    const paint = screen.getAllByRole('list', { name: 'Attachments' })[0]!;
    expect(within(paint).getAllByRole('img')).toHaveLength(7);
    fireEvent.click(within(paint).getByRole('button', { name: 'Show 9 more' }));
    expect(within(paint).getAllByRole('img')).toHaveLength(16);
    expect(within(paint).queryByRole('button')).toBeNull();
  });

  it('shows every picture where no row length is given, as the job’s page does', () => {
    draw();
    expect(
      within(screen.getAllByRole('list', { name: 'Attachments' })[0]!).getAllByRole('img'),
    ).toHaveLength(16);
  });

  // Production, 2026-12-22, job #21344: Jobber had 8 notes, all 8 were drawn, and
  // three of them were pictures alone -- yet the panel said "5 of 8 notes shown.
  // See them all in Jobber", counting only the notes with words.
  const count = (total: number) =>
    render(
      <JobberNotes
        empty="No notes"
        filesUnread={false}
        inJobber={(words) => <a href="https://jobber.example.test">{words}</a>}
        notes={NOTES}
        total={total}
      />,
    );

  it('counts a note of pictures alone as shown, so nothing is said to be missing when every note is here', () => {
    count(2);
    expect(screen.queryByText(/notes shown/)).toBeNull();
    expect(screen.queryByRole('link', { name: 'See them all in Jobber' })).toBeNull();
  });

  it('says how many of Jobber’s notes are here when Jobber has more than were read', () => {
    count(5);
    expect(screen.getByText(/2 of 5 notes shown\./)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'See them all in Jobber' })).toBeTruthy();
  });
});
