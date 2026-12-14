import type { MintedStockPieces } from '@texasrenters/shared';
import { createElement } from 'react';

import { api } from '@/lib/api';

import type { LabelPaper, LabelPick } from './label-sheets';

/**
 * Item labels as a PDF, made in the browser on a click (2026-11-19), as a
 * purchase order is: the Item codes tab already holds every code and
 * description it prints. The PDF library loads only when somebody prints.
 */

export const labelsFileName = (paper: LabelPaper, count: number) => `Item labels ${paper === 'SHEET' ? 'sheet' : 'roll'} (${count}).pdf`;

export async function labelsPdf(picks: readonly LabelPick[], paper: LabelPaper, startAt: number): Promise<Blob> {
  const [{ pdf }, { ItemLabelsDocument }] = await Promise.all([import('@react-pdf/renderer'), import('./label-document')]);
  return pdf(createElement(ItemLabelsDocument, { picks, paper, startAt }) as Parameters<typeof pdf>[0]).toBlob();
}

/**
 * A number for every label (the office, 2026-12-15: "each of those filter has
 * it's unique identification"): the server gives each one its own sticker
 * code, "FLT-TEST1.0042", so a technician's scan takes out that one piece,
 * once. Asked for on every print: a sheet printed again gets new numbers, and
 * the old ones are simply never scanned.
 */
export async function numberLabels(picks: readonly LabelPick[]): Promise<LabelPick[]> {
  const lines = picks.filter((pick) => pick.copies > 0).map((pick) => ({ code: pick.code, count: pick.copies }));
  if (!lines.length) return [...picks];
  const { pieces } = await api<MintedStockPieces>('/api/v1/admin/inventory/pieces', { method: 'POST', body: JSON.stringify({ lines }) });
  return picks.map((pick) => ({ ...pick, pieces: pieces.filter((piece) => piece.code === pick.code).map((piece) => piece.label) }));
}

/** Saved under its file name. */
export async function downloadLabels(picks: readonly LabelPick[], paper: LabelPaper, startAt: number) {
  const count = picks.reduce((sum, pick) => sum + pick.copies, 0);
  const url = URL.createObjectURL(await labelsPdf(await numberLabels(picks), paper, startAt));
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = labelsFileName(paper, count);
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    // After the click has handed the file to the browser.
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }
}

/** The frame the last print was sent from: kept until the next, since the print window still reads it. */
let printFrame: { frame: HTMLIFrameElement; url: string } | null = null;

/**
 * Straight to the printer (2026-12-14): the office prints its labels on Avery
 * 5160 sheets, and a PDF to save, find and open before every print was a step
 * too many. The PDF is loaded into a hidden frame and the browser's print
 * window opens on it, listing every printer this computer has. A web page
 * cannot choose the printer itself; that window is where it is chosen.
 *
 * Where the browser will not print a PDF from a frame, the PDF opens in a new
 * tab instead, to print from there; if that is blocked too, the page offers the
 * download. Returns how it went, so the page can say so.
 */
export async function printLabels(picks: readonly LabelPick[], paper: LabelPaper, startAt: number): Promise<'printing' | 'opened' | 'blocked'> {
  const url = URL.createObjectURL(await labelsPdf(await numberLabels(picks), paper, startAt));
  if (printFrame) {
    printFrame.frame.remove();
    URL.revokeObjectURL(printFrame.url);
    printFrame = null;
  }
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.title = 'Labels to print';
  // Off screen, not `display: none`: a frame that is not laid out is not printed.
  Object.assign(frame.style, { position: 'fixed', right: '0', bottom: '0', width: '1px', height: '1px', border: '0', opacity: '0' });
  printFrame = { frame, url };
  const loaded = new Promise<void>((resolve) => frame.addEventListener('load', () => resolve(), { once: true }));
  frame.src = url;
  document.body.appendChild(frame);
  await loaded;
  try {
    const view = frame.contentWindow;
    if (!view) throw new Error('no frame');
    view.focus();
    view.print();
    return 'printing';
  } catch {
    // A blocked pop-up returns null: the page then offers Download PDF.
    return window.open(url, '_blank') ? 'opened' : 'blocked';
  }
}
