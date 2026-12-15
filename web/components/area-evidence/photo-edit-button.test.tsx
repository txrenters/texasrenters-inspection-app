import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PhotoEditButton } from './PhotoEditButton';

/**
 * The pencil on a photograph's corner (the office, 2026-12-15: "add the edit
 * icon or pencil icon beside the actual item"). Everything here is invented.
 */

const access = vi.hoisted(() => ({ permissions: ['inspections:manage'] }));

vi.mock('@/lib/auth', () => ({
  usePermissions: () => ({ has: (key: string) => access.permissions.includes(key) }),
}));
vi.mock('./PhotoManageDialog', () => ({
  PhotoManageDialog: ({ mode, photo }: { mode: string; photo: { title: string } }) => (
    <div role="dialog">{`${mode} ${photo.title}`}</div>
  ),
}));

const show = (allowRemove?: boolean) =>
  render(
    <PhotoEditButton allowRemove={allowRemove} areaId="area-1" inspectionId="insp-1" photo={{ id: 'photo-1', title: 'Kitchen sink' }}>
      <span>Kitchen sink thumbnail</span>
    </PhotoEditButton>,
  );

function openMenu() {
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Edit photo: Kitchen sink' }), {
    button: 0,
    pointerId: 1,
    pointerType: 'mouse',
  });
}

beforeEach(() => {
  access.permissions = ['inspections:manage'];
});

describe('the pencil on a photograph', () => {
  it('offers Replace and Remove, each opening its dialog for that photograph', () => {
    show();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove photo' }));
    expect(screen.getByRole('dialog').textContent).toBe('remove Kitchen sink');
  });

  it('offers Replace alone on a service photograph, which answers the job checklist', () => {
    show(false);
    openMenu();
    expect(screen.queryByRole('menuitem', { name: 'Remove photo' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Replace photo' }));
    expect(screen.getByRole('dialog').textContent).toBe('replace Kitchen sink');
  });

  it('is not there for whoever may not edit inspections', () => {
    access.permissions = [];
    show();
    expect(screen.getByText('Kitchen sink thumbnail')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Edit photo/ })).toBeNull();
  });
});
