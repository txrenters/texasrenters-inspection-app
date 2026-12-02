import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { NoteFiles } from './jobber-visit-popup';

/** The office, 2026-12-03: "in jobber there is attachment, its either pictures or video, can we also include it here". */
describe("the files on a Jobber job's notes", () => {
  const files = [
    { name: 'before.jpg', contentType: 'image/jpeg', url: 'https://files.example.test/before.jpg', createdAt: null },
    { name: 'walk.mov', contentType: null, url: 'https://files.example.test/walk.mov', createdAt: null },
    { name: 'estimate.pdf', contentType: 'application/pdf', url: 'https://files.example.test/estimate.pdf', createdAt: null },
  ];

  it('shows a picture that opens full size, a video that is fetched only when played, and anything else as a link', () => {
    render(<NoteFiles files={files} total={5} />);
    const section = screen.getByRole('region', { name: 'Attachments' });

    const picture = within(section).getByRole('img', { name: 'before.jpg' });
    expect(picture.getAttribute('src')).toBe('https://files.example.test/before.jpg');
    expect(picture.closest('a')?.getAttribute('target')).toBe('_blank');

    // Told a video by its name when Jobber gives no type.
    const video = within(section).getByLabelText('walk.mov');
    expect(video.tagName).toBe('VIDEO');
    expect(video.getAttribute('preload')).toBe('none');

    expect(within(section).getByRole('link', { name: 'estimate.pdf' }).getAttribute('href')).toBe('https://files.example.test/estimate.pdf');
    expect(within(section).getByText('2 more in Jobber')).toBeTruthy();
  });

  it('says so when they could not be read, and says nothing when there are none', () => {
    const { rerender, container } = render(<NoteFiles files={null} total={0} />);
    expect(screen.getByText('The attachments could not be read from Jobber')).toBeTruthy();

    rerender(<NoteFiles files={[]} total={0} />);
    expect(container.textContent).toBe('');
    // A copy read before the files were asked for.
    rerender(<NoteFiles files={undefined} total={0} />);
    expect(container.textContent).toBe('');
  });
});
