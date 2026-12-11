import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AlertDialog, AlertDialogContent, AlertDialogTitle } from '@/components/ui/alert-dialog';

import { OfficePhotoUpload, officePhotoProblem } from './office-photo-upload';

/**
 * The office adds photographs itself (2026-12-12: "office should be able to
 * upload evidence also"). Ids, names and files invented.
 */

const upload = vi.hoisted(() => ({ mutateAsync: vi.fn() }));
vi.mock('@/lib/queries', () => ({ useAdminMutations: () => ({ uploadOfficePhoto: upload }) }));
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: [{ id: 'item-sink', label: 'Sink' }] }) }));
// Radix Select does not open in jsdom; each option stands in as a button.
vi.mock('@/components/ui/select', () => ({
  Select: ({ children, onValueChange }: { children: React.ReactNode; onValueChange: (value: string) => void }) => (
    <div
      onClick={(event) => {
        const value = (event.target as HTMLElement).dataset.value;
        if (value) onValueChange(value);
      }}
    >
      {children}
    </div>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ children, value }: { children: React.ReactNode; value: string }) => (
    <button data-value={value} type="button">
      {children}
    </button>
  ),
}));

const AREAS = [{ id: 'area-kitchen', name: 'Kitchen', floorName: 'Ground Floor', propertyAreaId: 'catalog-kitchen' }];
const photo = (name: string, type = 'image/jpeg', size = 1_000) => {
  const file = new File(['x'], name, { type });
  Object.defineProperty(file, 'size', { value: size });
  return file;
};
// It lives in the request dialog, whose Cancel it uses.
const open = (onClose: () => void = vi.fn()) =>
  render(
    <AlertDialog open>
      <AlertDialogContent>
        <AlertDialogTitle>Request more evidence</AlertDialogTitle>
        <OfficePhotoUpload areas={AREAS} inspectionId="insp-1" onClose={onClose} />
      </AlertDialogContent>
    </AlertDialog>,
  );
const choose = (...files: File[]) =>
  fireEvent.change(screen.getByLabelText('Photos (one or many)'), { target: { files } });

beforeEach(() => {
  upload.mutateAsync.mockReset();
  upload.mutateAsync.mockResolvedValue({ id: 'photo' });
});

describe('the office uploading photos to an area', () => {
  it('sends each photo on its own to the chosen area, with its item and caption, then closes', async () => {
    const onClose = vi.fn();
    open(onClose);

    expect(screen.getByRole('button', { name: 'Upload photo' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Kitchen · Ground Floor' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sink' }));
    const [one, two] = [photo('one.jpg'), photo('two.png', 'image/png')];
    choose(one, two);
    fireEvent.change(screen.getByLabelText('Caption (optional)'), { target: { value: ' Under the sink ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Upload 2 photos' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const calls = upload.mutateAsync.mock.calls.map(([call]) => call);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      id: 'insp-1',
      areaId: 'area-kitchen',
      file: one,
      checklistItemId: 'item-sink',
      label: 'Under the sink',
    });
    expect(calls[1].file).toBe(two);
    // A key each, so a retry is never a second copy.
    expect(calls[0].idempotencyKey).not.toBe(calls[1].idempotencyKey);
  });

  it('after a failure, sends only what did not arrive, under the same key', async () => {
    const onClose = vi.fn();
    upload.mutateAsync
      .mockResolvedValueOnce({ id: 'first' })
      .mockRejectedValueOnce(new Error('The connection dropped.'));
    open(onClose);
    fireEvent.click(screen.getByRole('button', { name: 'Kitchen · Ground Floor' }));
    const [one, two] = [photo('one.jpg'), photo('two.jpg')];
    choose(one, two);
    fireEvent.click(screen.getByRole('button', { name: 'Upload 2 photos' }));

    expect(await screen.findByText(/1 of 2 uploaded\. The connection dropped\./)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Upload 2 photos' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const calls = upload.mutateAsync.mock.calls.map(([call]) => call);
    expect(calls.map((call) => call.file)).toEqual([one, two, two]);
    expect(calls[2].idempotencyKey).toBe(calls[1].idempotencyKey);
  });

  it('adds to the list when photos are chosen again, lists each once, and lets one be taken out', async () => {
    const onClose = vi.fn();
    open(onClose);
    fireEvent.click(screen.getByRole('button', { name: 'Kitchen · Ground Floor' }));
    const [one, two, three] = [photo('one.jpg'), photo('two.jpg'), photo('three.jpg')];

    choose(one, two);
    // A second trip to the picker, with one already listed.
    choose(two, three);
    expect(screen.getByRole('list', { name: '3 photos chosen' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload 3 photos' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Take out two.jpg' }));
    fireEvent.click(screen.getByRole('button', { name: 'Upload 2 photos' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(upload.mutateAsync.mock.calls.map(([call]) => call.file)).toEqual([one, three]);
  });

  it('says why files cannot be sent, before sending any', () => {
    expect(officePhotoProblem([photo('a.jpg')])).toBeNull();
    expect(officePhotoProblem([photo('scan.heic', 'image/heic')])).toBe('scan.heic is not a JPEG, PNG or WebP photo.');
    expect(officePhotoProblem([photo('big.jpg', 'image/jpeg', 30_000_001)])).toBe('big.jpg is larger than 30 MB.');
    expect(officePhotoProblem(Array.from({ length: 21 }, (_, index) => photo(`${index}.jpg`)))).toBe(
      'Choose at most 20 photos at a time.',
    );

    open();
    fireEvent.click(screen.getByRole('button', { name: 'Kitchen · Ground Floor' }));
    choose(photo('notes.pdf', 'application/pdf'));
    expect(screen.getByText('notes.pdf is not a JPEG, PNG or WebP photo.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload photo' })).toBeDisabled();
  });
});
