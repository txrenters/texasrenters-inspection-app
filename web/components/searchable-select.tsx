'use client';

import { CheckIcon, ChevronsUpDownIcon, PlusIcon } from 'lucide-react';
import { useEffect, useMemo, useState, type UIEvent } from 'react';

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Badge } from '@/components/ui/badge';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

export type SearchableSelectOption = {
  value: string;
  label: string;
  searchText?: string;
  /**
   * A short word shown beside the label, in the list and on the trigger.
   *
   * For a fact that qualifies the option rather than names it — "Demo" on a
   * property that is not a real home. On the trigger as well as in the list
   * because the trigger is what the reader sees while they submit the form, and
   * a qualifier that vanished at the moment of choosing would be worse than
   * never showing it.
   */
  badge?: string;
  /**
   * A line under the label, in the list only: what choosing this one does,
   * where that is not choosing it -- "Assign this address to a client".
   */
  detail?: string;
};

/**
 * What was typed matches an option when every word of it is in the option, in
 * any order and any case (2026-11-13): "air moses" finds "Air Filter Income:
 * Moses", and "4307" an account by its code. Command's own matcher scores
 * letters in order anywhere, so "air filter mo" kept every Air Filter option.
 */
export function matchesWords(value: string, search: string): number {
  const text = value.toLowerCase();
  return search
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => text.includes(word))
    ? 1
    : 0;
}

/**
 * Combobox, built on the shadcn Popover + Command pair.
 *
 * A trigger button plus a popover-owned search field, rather than one `<input>`
 * serving as both the selected-value display and the search box. Command
 * supplies the roving focus, type-ahead and Escape handling.
 *
 * Filtering stays server-driven when `onSearch` is supplied: Command's built-in
 * matcher is switched off in that case so it cannot hide rows the server just
 * returned.
 */
export function SearchableSelect({
  id,
  value,
  options,
  placeholder,
  searchPlaceholder = 'Search…',
  emptyMessage = 'No matching options.',
  clearLabel,
  disabled = false,
  hasMore = false,
  loadingMore = false,
  selectedOption,
  optionsLabel = 'Options',
  loadingMoreLabel = 'Loading more options…',
  moreHint = 'Scroll for more options',
  className,
  contentClassName,
  ariaLabel,
  wrap = false,
  onChange,
  onSearch,
  onLoadMore,
  footerAction,
}: {
  id: string;
  value: string;
  options: SearchableSelectOption[];
  placeholder: string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  clearLabel?: string;
  disabled?: boolean;
  hasMore?: boolean;
  loadingMore?: boolean;
  selectedOption?: SearchableSelectOption;
  optionsLabel?: string;
  loadingMoreLabel?: string;
  moreHint?: string;
  className?: string;
  /** The list's own classes: a narrow table cell's list wider than the cell (2026-11-13). */
  contentClassName?: string;
  /** Its name, where no label names it -- a cell of a table row (2026-11-13). */
  ariaLabel?: string;
  /**
   * The chosen label, and each in the list, on as many lines as it needs
   * instead of cut short (2026-11-13): a table row grows to fit it, as Xero's
   * invoice lines do.
   */
  wrap?: boolean;
  onChange: (value: string) => void;
  onSearch?: (query: string) => void;
  onLoadMore?: () => void;
  /**
   * One thing to do under the list that is not choosing from it (2026-12-17):
   * Jobber's "Create client or address" under its client search. Always shown,
   * whatever was typed, and the list closes as it is pressed.
   */
  footerAction?: { label: string; onSelect: (typed: string) => void };
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selectedCache, setSelectedCache] = useState<SearchableSelectOption>();

  const availableOptions = useMemo(
    () => (clearLabel ? [{ value: '', label: clearLabel }, ...options] : options),
    [clearLabel, options],
  );
  const selected =
    availableOptions.find((option) => option.value === value) ??
    (selectedCache?.value === value ? selectedCache : undefined) ??
    (selectedOption?.value === value ? selectedOption : undefined);

  // Remember the chosen option: a server-driven search can drop it out of
  // `options` on the next keystroke, and the trigger still has to show its label.
  useEffect(() => {
    const match = availableOptions.find((option) => option.value === value);
    if (match) setSelectedCache(match);
  }, [availableOptions, value]);

  const searching = query.trim().length > 0;
  // A button centres its text: a label on several lines reads from the left.
  const labelClass = wrap ? 'min-w-0 text-left break-words whitespace-normal' : 'min-w-0 truncate';

  /**
   * The rows actually rendered.
   *
   * The chosen option is pinned to the top when the loaded page does not
   * contain it — with paginated or auto-filled values it usually will not, and
   * the list would then open with no checkmark anywhere, silently disagreeing
   * with the trigger above it.
   *
   * Not pinned while searching: a row that does not match what was typed is
   * noise, and the checkmark on the trigger still carries the current value.
   */
  const listOptions = useMemo(() => {
    if (searching || !selected) return availableOptions;
    return availableOptions.some((option) => option.value === selected.value)
      ? availableOptions
      : [selected, ...availableOptions];
  }, [availableOptions, searching, selected]);

  /** cmdk matches on the item's `value`, so this must be built identically. */
  const itemValue = (option: SearchableSelectOption) =>
    `${option.label} ${option.searchText ?? ''}`.trim();

  useEffect(() => {
    if (!open || !onSearch) return;
    const timer = window.setTimeout(() => onSearch(query.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [open, onSearch, query]);

  function handleOpenChange(next: boolean) {
    setOpen(next);
    // Reset on close so reopening starts from the full list rather than the
    // last query's narrowed results.
    if (!next) {
      setQuery('');
      onSearch?.('');
    }
  }

  // Reads the scrolling element from the event rather than a ref: CommandList
  // owns its own inner sizer, so a forwarded ref does not reliably land on the
  // node that actually scrolls.
  function handleScroll(event: UIEvent<HTMLDivElement>) {
    if (!hasMore || loadingMore || !onLoadMore) return;
    const element = event.currentTarget;
    if (element.scrollTop + element.clientHeight >= element.scrollHeight - 24) onLoadMore();
  }

  return (
    <Popover onOpenChange={handleOpenChange} open={open}>
      <PopoverTrigger asChild>
        <button
          aria-expanded={open}
          aria-label={ariaLabel}
          className={cn(
            'border-input flex h-9 w-full items-center justify-between gap-2 rounded-md border bg-transparent px-3 py-2 text-sm outline-none',
            'focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]',
            'dark:bg-input/30 dark:hover:bg-input/50 transition-[color,box-shadow]',
            'disabled:cursor-not-allowed disabled:opacity-50',
            selected ? 'text-foreground' : 'text-muted-foreground',
            className,
          )}
          disabled={disabled}
          id={id}
          role="combobox"
          type="button"
        >
          {/* min-w-0 is what makes `truncate` actually take effect: without it
              the flex item cannot shrink below its content width. */}
          <span className={labelClass}>{selected?.label ?? placeholder}</span>
          {selected?.badge ? (
            <Badge className="shrink-0" variant="warning">
              {selected.badge}
            </Badge>
          ) : null}
          {/* `ml-auto` so the chevron stays at the right edge once a badge sits
              between it and the label. */}
          <ChevronsUpDownIcon aria-hidden className={cn('ml-auto size-4 shrink-0 opacity-50', wrap && 'mt-0.5')} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className={cn('w-(--radix-popover-trigger-width) p-0', contentClassName)}>
        <Command defaultValue={selected ? itemValue(selected) : undefined} filter={matchesWords} shouldFilter={!onSearch}>
          <CommandInput onValueChange={setQuery} placeholder={searchPlaceholder} value={query} />
          <CommandList onScroll={handleScroll}>
            <CommandEmpty>{emptyMessage}</CommandEmpty>
            <CommandGroup heading={optionsLabel}>
              {listOptions.map((option) => (
                <CommandItem
                  key={option.value || '__clear__'}
                  onSelect={() => {
                    onChange(option.value);
                    handleOpenChange(false);
                  }}
                  value={itemValue(option)}
                >
                  <CheckIcon
                    aria-hidden
                    className={cn('size-4', option.value === value ? 'opacity-100' : 'opacity-0')}
                  />
                  {option.detail ? (
                    <span className="min-w-0">
                      <span className={cn('block', labelClass)}>{option.label}</span>
                      <span className="text-muted-foreground block text-xs">{option.detail}</span>
                    </span>
                  ) : (
                    <span className={labelClass}>{option.label}</span>
                  )}
                  {option.badge ? (
                    <Badge className="shrink-0" variant="warning">
                      {option.badge}
                    </Badge>
                  ) : null}
                </CommandItem>
              ))}
            </CommandGroup>
            {loadingMore ? (
              <p className="text-muted-foreground px-3 py-2 text-xs" role="status">
                {loadingMoreLabel}
              </p>
            ) : hasMore ? (
              <p className="text-muted-foreground px-3 py-2 text-xs">{moreHint}</p>
            ) : null}
          </CommandList>
          {footerAction ? (
            <button
              className="text-primary hover:bg-accent focus-visible:bg-accent flex w-full items-center gap-2 border-t px-3 py-2 text-left text-sm font-medium outline-none"
              onClick={() => {
                // What was typed goes with it: an address searched for and not found is the one to make.
                const typed = query.trim();
                handleOpenChange(false);
                footerAction.onSelect(typed);
              }}
              type="button"
            >
              <PlusIcon aria-hidden className="size-4" />
              {footerAction.label}
            </button>
          ) : null}
        </Command>
      </PopoverContent>
    </Popover>
  );
}
