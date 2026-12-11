import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PhotoManageDialog } from './PhotoManageDialog';

/**
 * The office removes or replaces a photograph (2026-12-12: "they want to be
 * able to remove or replace evidence too"). Ids, names and files invented.
 */

const remove = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false, isError: false, error: null }));
const replace = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false, isError: false, error: null }));
vi.mock('@/lib/queries', () => ({ useAdminMutations: () => ({ removePhoto: remove, replacePhoto: replace }) }));

const PHOTO = { id: 'photo-1', title: 'Under the sink' };
const open = (mode: 'remove' | 'replace', onDone = vi.fn(), onCancel = vi.fn()) =>
  render(
    <PhotoManageDialog
      areaId="area-kitchen"
      inspectionId="insp-1"
      mode={mode}
      onCancel={onCancel}
      onDone={onDone}
      photo={PHOTO}
    />,
  );

beforeEach(() => {
  remove.mutate.mockReset();
  replace.mutate.mockReset();
});

describe('removing a photo', () => {
  it('needs a reason, says the file is kept, and sends the photo with the reason', () => {
    const onDone = vi.fn();
    open('remove', onDone);

    expect(screen.getByText(/The original file is kept, and the inspection’s history records who did this and why\./)).toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Remove photo' });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'no' } });
    expect(button).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: '  Taken at the wrong property.  ' } });
    fireEvent.click(button);

    expect(remove.mutate.mock.calls[0]?.[0]).toEqual({
      id: 'insp-1',
      areaId: 'area-kitchen',
      photoId: 'photo-1',
      reason: 'Taken at the wrong property.',
    });
    // Closes only once the server has done it.
    expect(onDone).not.toHaveBeenCalled();
    remove.mutate.mock.calls[0]?.[1].onSuccess();
    expect(onDone).toHaveBeenCalled();
    expect(replace.mutate).not.toHaveBeenCalled();
  });
});

describe('replacing a photo', () => {
  it('needs the new photo as well as the reason, and sends both under one key', () => {
    open('replace');
    const button = screen.getByRole('button', { name: 'Replace photo' });
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'The first one is blurred.' } });
    expect(button).toBeDisabled();

    const file = new File(['x'], 'better.jpg', { type: 'image/jpeg' });
    fireEvent.change(screen.getByLabelText('New photo'), { target: { files: [file] } });
    fireEvent.click(button);
    fireEvent.click(button);

    const calls = replace.mutate.mock.calls.map(([call]) => call);
    expect(calls[0]).toMatchObject({
      id: 'insp-1',
      areaId: 'area-kitchen',
      photoId: 'photo-1',
      reason: 'The first one is blurred.',
      file,
    });
    // Pressed twice: the same replacement, never two.
    expect(calls[1].idempotencyKey).toBe(calls[0].idempotencyKey);
  });

  it('refuses a file that is not a photo the console takes', () => {
    open('replace');
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'The first one is blurred.' } });
    fireEvent.change(screen.getByLabelText('New photo'), {
      target: { files: [new File(['x'], 'scan.heic', { type: 'image/heic' })] },
    });

    expect(screen.getByText('scan.heic is not a JPEG, PNG or WebP photo.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Replace photo' })).toBeDisabled();
  });
});
