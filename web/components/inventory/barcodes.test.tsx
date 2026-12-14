import type { StockItemRow } from '@texasrenters/shared';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LABEL_PAPER_KEY, PrintLabels } from './print-labels';
import { ScanField, scannedItem } from './scan-field';

/** Bar codes in the console (2026-11-19). Every item invented. */

const download = vi.hoisted(() => ({
  downloadLabels: vi.fn(async () => undefined),
  printLabels: vi.fn(async (): Promise<'printing' | 'opened' | 'blocked'> => 'printing'),
}));
vi.mock('@/lib/item-labels/download-labels', () => download);

const item = (over: Partial<StockItemRow> = {}): StockItemRow => ({
  id: 'item-filter',
  code: 'FLT-16251',
  name: 'Filter 16x25x1',
  unit: 'pcs',
  category: { id: 'cat-filters', name: 'Filters' },
  company: null,
  reorderLevel: 24,
  reorderQuantity: 48,
  usualVendor: null,
  lineType: { id: 'type-item', code: 'ITEM', name: 'Item', keepsStock: true },
  priceCents: 342,
  active: true,
  onHand: 27,
  inStockrooms: 18,
  inVans: 9,
  valueCents: 9234,
  status: 'ENOUGH',
  ...over,
});
const ITEMS = [item(), item({ id: 'item-battery', code: 'BAT-9V', name: 'Battery, 9 V' }), item({ id: 'item-old', code: 'OLD-0003', name: 'Discontinued filter', active: false })];

beforeEach(() => {
  download.downloadLabels.mockClear();
  download.printLabels.mockClear();
  window.localStorage.removeItem(LABEL_PAPER_KEY);
});

describe('a scan', () => {
  it('names an item by its whole code, forgiving capitals and spaces', () => {
    expect(scannedItem(ITEMS, ' flt-16251 ')?.id).toBe('item-filter');
    expect(scannedItem(ITEMS, 'FLT-1625')).toBeNull();
    expect(scannedItem(ITEMS, '')).toBeNull();
  });

  it('acts on Enter, as a scanner device presses it, then empties for the next label', () => {
    const onItem = vi.fn();
    render(<ScanField id="scan" items={ITEMS} onItem={onItem} />);
    const field = screen.getByLabelText('Scan or type an item code') as HTMLInputElement;
    fireEvent.change(field, { target: { value: 'bat-9v' } });
    expect(onItem).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onItem).toHaveBeenCalledWith(ITEMS[1]);
    expect(field.value).toBe('');
    expect(screen.getByText('BAT-9V found.')).toBeTruthy();
  });

  it('says so when no item has the code, or when the screen will not take it', () => {
    const onItem = vi.fn(() => 'FLT-16251 is not in that place.');
    render(<ScanField id="scan" items={ITEMS} onItem={onItem} />);
    const field = screen.getByLabelText('Scan or type an item code');
    fireEvent.change(field, { target: { value: 'XYZ-999' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(screen.getByText('No item has the code XYZ-999.')).toBeTruthy();
    fireEvent.change(field, { target: { value: 'FLT-16251' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(screen.getByText('FLT-16251 is not in that place.')).toBeTruthy();
  });

  it('never submits the form it sits in', () => {
    const submitted = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    render(
      <form onSubmit={submitted}>
        <ScanField id="scan" items={ITEMS} onItem={() => undefined} />
      </form>,
    );
    const field = screen.getByLabelText('Scan or type an item code');
    fireEvent.change(field, { target: { value: 'FLT-16251' } });
    expect(fireEvent.keyDown(field, { key: 'Enter' })).toBe(false);
    expect(submitted).not.toHaveBeenCalled();
  });
});

describe('printing labels', () => {
  const mount = () => {
    const onBack = vi.fn();
    render(<PrintLabels items={ITEMS} onBack={onBack} />);
    return { onBack, make: screen.getByRole('button', { name: 'Download PDF' }) as HTMLButtonElement };
  };

  it('offers the codes in use, and prints nothing until one is ticked', () => {
    const { make } = mount();
    const table = screen.getByRole('table', { name: 'Item codes to print' });
    expect(within(table).queryByText('OLD-0003')).toBeNull();
    expect(make.disabled).toBe(true);
    expect(screen.getByText('Tick at least one item code.')).toBeTruthy();
    // The preview draws both bar codes of the first item.
    // The preview shows a numbered sticker: each label prints with a number of its own (2026-12-15).
    expect(screen.getByRole('img', { name: 'Striped bar code for FLT-16251.0001' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'QR code for FLT-16251.0001' })).toBeTruthy();
  });

  it('makes a sheet of what was ticked, as many of each as typed, from the label said', async () => {
    const { make } = mount();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Print FLT-16251' }));
    fireEvent.change(screen.getByLabelText('Labels for FLT-16251'), { target: { value: '6' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Print BAT-9V' }));
    fireEvent.change(screen.getByLabelText('Start at label'), { target: { value: '4' } });
    expect(screen.getByText('2 items, 7 labels')).toBeTruthy();
    fireEvent.click(make);
    await waitFor(() =>
      expect(download.downloadLabels).toHaveBeenCalledWith(
        [
          { code: 'FLT-16251', name: 'Filter 16x25x1', unit: 'pcs', copies: 6 },
          { code: 'BAT-9V', name: 'Battery, 9 V', unit: 'pcs', copies: 1 },
        ],
        'SHEET',
        4,
      ),
    );
  });

  it('ticks every code in use at once, and goes back', () => {
    const { onBack } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Tick all' }));
    expect(screen.getByText('2 items, 2 labels')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to item codes' }));
    expect(onBack).toHaveBeenCalled();
  });

  it('refuses a number of labels or a starting place that is not one', () => {
    const { make } = mount();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Print FLT-16251' }));
    fireEvent.change(screen.getByLabelText('Labels for FLT-16251'), { target: { value: '0' } });
    expect(screen.getByText('Say how many labels of FLT-16251: 1 to 600.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Labels for FLT-16251'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Start at label'), { target: { value: '31' } });
    expect(screen.getByText('Start at a label from 1 to 30.')).toBeTruthy();
    expect(make.disabled).toBe(true);
    expect(download.downloadLabels).not.toHaveBeenCalled();
  });

  /**
   * Straight to the printer (the office, 2026-12-14: "connect it to printers
   * avalable so they can print those QR from the office ... on sticker paper").
   */
  it('prints what was ticked straight away, and says to print at actual size', async () => {
    mount();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Print BAT-9V' }));
    fireEvent.click(screen.getByRole('button', { name: 'Print' }));
    await waitFor(() => expect(download.printLabels).toHaveBeenCalledWith([{ code: 'BAT-9V', name: 'Battery, 9 V', unit: 'pcs', copies: 1 }], 'SHEET', 1));
    expect(download.downloadLabels).not.toHaveBeenCalled();
    expect(await screen.findByText('Choose the printer with the label sheets in it, and print at actual size (100%).')).toBeTruthy();
  });

  it('offers the download when the browser will not open the print window', async () => {
    download.printLabels.mockResolvedValueOnce('blocked');
    mount();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Print BAT-9V' }));
    fireEvent.click(screen.getByRole('button', { name: 'Print' }));
    expect(await screen.findByText('This browser would not open the print window. Use Download PDF and print the file.')).toBeTruthy();
  });

  // The office, 2026-12-15: "it can't print all the available qr of all the stock on that item".
  it('opens from a Stock row with that item ticked, a label for each piece on hand, never one switched off, and says where it goes back to', () => {
    const onBack = vi.fn();
    render(<PrintLabels backLabel="Back to stock" items={ITEMS} onBack={onBack} ticked={['item-battery', 'item-old']} />);
    expect(screen.getByText('1 item, 27 labels')).toBeTruthy();
    expect((screen.getByLabelText('Labels for BAT-9V') as HTMLInputElement).value).toBe('27');
    expect((screen.getByRole('checkbox', { name: 'Print BAT-9V' }) as HTMLButtonElement).getAttribute('data-state')).toBe('checked');
    fireEvent.click(screen.getByRole('button', { name: 'Back to stock' }));
    expect(onBack).toHaveBeenCalled();
  });

  it('labels every piece on hand: what is ticked, or every item with stock when nothing is', async () => {
    const items = [...ITEMS, item({ id: 'item-empty', code: 'EMP-1', name: 'Nothing left', onHand: 0 })];
    const { unmount } = render(<PrintLabels items={items} onBack={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'Label every piece on hand' }));
    // FLT-16251 and BAT-9V hold 27 each; EMP-1 has none and is left alone.
    expect(screen.getByText('2 items, 54 labels')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Print EMP-1' }).getAttribute('data-state')).toBe('unchecked');
    fireEvent.click(screen.getByRole('button', { name: 'Print' }));
    await waitFor(() =>
      expect(download.printLabels).toHaveBeenCalledWith(
        [
          { code: 'FLT-16251', name: 'Filter 16x25x1', unit: 'pcs', copies: 27 },
          { code: 'BAT-9V', name: 'Battery, 9 V', unit: 'pcs', copies: 27 },
        ],
        'SHEET',
        1,
      ),
    );
    unmount();

    render(<PrintLabels items={items} onBack={() => undefined} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Print BAT-9V' }));
    fireEvent.click(screen.getByRole('button', { name: 'Label every piece on hand' }));
    expect(screen.getByText('1 item, 27 labels')).toBeTruthy();
  });

  it('keeps the paper last chosen for the next print', () => {
    window.localStorage.setItem(LABEL_PAPER_KEY, 'ROLL');
    mount();
    expect(screen.queryByLabelText('Start at label')).toBeNull();
    expect(screen.getByText('Label printer roll, one label a page (2.25 × 1.25 in)')).toBeTruthy();
  });

  it('says so when the PDF could not be made', async () => {
    download.downloadLabels.mockRejectedValueOnce(new Error('no'));
    const { make } = mount();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Print BAT-9V' }));
    fireEvent.click(make);
    expect(await screen.findByText('The labels could not be made. Try again.')).toBeTruthy();
  });
});
