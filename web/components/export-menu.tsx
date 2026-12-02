'use client';

import { ChevronDownIcon, DownloadIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Spinner } from '@/components/ui/spinner';

export type ExportFormat = 'csv' | 'pdf';

/**
 * Export, for a list page's toolbar (2026-12-03): a CSV for a spreadsheet or
 * a PDF to print, of the list the page is showing.
 *
 * The page says how to make the file; this holds the button. It cannot be
 * pressed again while one is being made, and a failure says the server's own
 * words rather than leaving the button spinning.
 */
export function ExportMenu({
  className,
  disabled,
  onExport,
}: {
  className?: string;
  /** While the list is loading, or when it is empty. */
  disabled?: boolean;
  onExport: (format: ExportFormat) => Promise<void>;
}) {
  const [exporting, setExporting] = useState<ExportFormat | null>(null);
  const run = async (format: ExportFormat) => {
    setExporting(format);
    try {
      await onExport(format);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The export could not be made.');
    } finally {
      setExporting(null);
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button className={className} disabled={disabled || exporting !== null} variant="outline">
          {/* Hidden from the button's name: its words already say it is working. */}
          {exporting ? <Spinner aria-hidden /> : <DownloadIcon />}
          {exporting ? 'Exporting…' : 'Export'}
          <ChevronDownIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => void run('csv')}>CSV (spreadsheet)</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void run('pdf')}>PDF</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
