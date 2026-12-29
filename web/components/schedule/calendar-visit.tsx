'use client';

import type { JobberDayRow } from '@texasrenters/shared';
import { CheckIcon, SirenIcon } from 'lucide-react';
import { toast } from 'sonner';
import Link from 'next/link';
import { useRef, useState, type CSSProperties } from 'react';

import { Button } from '@/components/ui/button';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { isWorkOrderVisit } from '@/components/work-order-dialog';
import { businessTimeOfDay } from '@/lib/clock';
import { formatScheduledDate, humanize } from '@/lib/format';
import { typeTitle, typeTone } from '@/lib/inspection-type-tone';
import { JOBBER_DAY_LABEL, isOneSided, jobberDayTone } from '@/lib/jobber-day';
import { useSendWorkOrderToJobber } from '@/lib/queries';
import { statusGroup, taskPlaceOf, visitName, visitStart, weekdayOf } from '@/lib/schedule-calendar';
import { useHoverStore } from '@/lib/schedule-hover';
import { cn } from '@/lib/utils';

import { JobberVisitPopup, VisitWindows, useDragged, type VisitWindow } from './jobber-visit-popup';
import { PersonDisc } from './person-disc';
import { POPUP_EDGE_PX, SCROLLED_AWAY, popupSide, useScrolledAway } from './popup-placement';
import { AppVisitPopup } from './app-visit-popup';
import { AppVisitWindows, type AppVisitWindow } from './app-visit-windows';
import { OnSiteCardLine, OnSitePopupLine } from './on-site';
import { ScheduleItemPopup } from './schedule-item-popup';
import { EMERGENCY_CARD } from './work-order-tag';

/** Who a visit is with, as either side names them. */
export const personOf = (row: JobberDayRow) => row.here?.technician ?? row.jobber?.technician ?? null;

export { PersonDisc };

/**
 * Jobber's own visit card (the office, 2026-12-02, with a column of Jobber's
 * beside one of ours: "the ui in card calendar should be the same as the
 * jobber"): filled green with white words, in every theme, where ours was a
 * grey dashed outline. For Jobber's work that is not an inspection -- an
 * inspection keeps its type's colour, which Jobber has no word for.
 */
export const JOBBER_WORK_CARD = 'border-l-jobber-visit-edge bg-jobber-visit text-jobber-visit-foreground hover:bg-jobber-visit/85';

const STATUS_WORDS: Record<string, string> = {
  upcoming: 'To do',
  active: 'In progress',
  done: 'Done',
  cancelled: 'Cancelled',
  jobber: 'Only in Jobber',
  work: 'Jobber work',
};

/**
 * One visit on the calendar, as Jobber draws one: a tinted card in its type's
 * colour with who is on it, a tick once it is done, and its time when it has
 * one. A visit that differs from Jobber carries a dot; one that exists on only
 * one side is dashed, as on the comparison. Jobber's work that is not an
 * inspection is Jobber's green card. A name too long for the card goes on to a
 * second line, as Jobber's does, and no further. It breaks between words; only
 * a word longer than the card itself is cut (2026-12-07: every name was cut
 * wherever the line ended, "Maintena" over "nce").
 *
 * A click on a visit Jobber has opens Jobber's own popup (JobberVisitPopup):
 * the same size, moved by its handle, with its buttons -- none of which change
 * Jobber yet. A visit only here opens what it is and the way to it.
 *
 * The popup is never taller than the screen has room for, and is put away
 * while its card is scrolled out of the calendar (2026-12-07). Visit details
 * and Edit visit are drawn here, outside it, and it closes as one opens.
 */
export function CalendarVisit({
  date,
  person: named,
  row,
  showPerson = true,
  style,
  className,
  drag,
}: {
  date: string;
  /**
   * Who it is with, as the calendar resolved it from the day's technicians.
   * Falls back to the row's own names, which either side may leave empty.
   */
  person?: string | null;
  row: JobberDayRow;
  /** Off in a technician's own column, where the column already says who. */
  showPerson?: boolean;
  style?: CSSProperties;
  className?: string;
  /** The Day view's, for a card that can be dragged to another column or hour (2026-12-03). */
  drag?: { onStart: () => void; onEnd: () => void; moving: boolean };
}) {
  const tone = typeTone(row.inspectionType);
  const group = statusGroup(row);
  // Jobber work that is not an inspection (2026-11-25): Jobber's title and tick, nothing to open here.
  const work = Boolean(row.jobberWork);
  const done = group === 'done' || (work && Boolean(row.jobber?.completed));
  const label = visitName(row);
  const start = visitStart(row);
  const time = businessTimeOfDay(start);
  const person = named !== undefined ? named : personOf(row);
  // Everyone Jobber has on it, as its popup lists them; one person otherwise.
  const team: (string | null)[] = row.jobber?.technician?.includes(', ') ? row.jobber.technician.split(', ') : [person];
  // A task or an event of the office's own (2026-12-01): not a visit, so nothing to set beside Jobber.
  const item = row.item ?? null;
  const [open, setOpen] = useState(false);
  // Which side of the card the popup is on. Settled as it opens and kept while it closes: it must not change sides as it fades.
  const [side, setSide] = useState<'right' | 'bottom'>('bottom');
  const dragged = useDragged();
  // The card: where the keyboard comes back to when one of its windows closes, and what the popup is hidden with.
  const card = useRef<HTMLButtonElement>(null);
  const away = useScrolledAway(card, open);
  // Visit details or Edit visit. Drawn only once one has been asked for: a week is a hundred cards.
  const [shown, setShown] = useState<VisitWindow | null>(null);
  const [windows, setWindows] = useState(false);
  // A visit only this app has: the same popup as Jobber's, from this app's own record of it (2026-12-21).
  const own = !row.jobber && !item && Boolean(row.inspectionId);
  // Its Visit details or Edit visit, drawn only once one has been asked for.
  const [ownShown, setOwnShown] = useState<AppVisitWindow | null>(null);
  const [ownWindows, setOwnWindows] = useState(false);
  // The map beside the calendar marks the property of the card the pointer is on, as Jobber's does (2026-12-01).
  const hover = useHoverStore();
  const hoverKey = `${row.key}|${date}`;
  // A task at a supply store has a place of its own and no property (2026-12-29): marked there, as Jobber marks it.
  const taskPlace = taskPlaceOf(row);
  const markedAt = row.buildingId ?? taskPlace?.id ?? null;
  const mark =
    hover && markedAt
      ? () =>
          hover.set({
            key: hoverKey,
            buildingId: markedAt,
            ...(taskPlace ? { place: { latitude: taskPlace.latitude, longitude: taskPlace.longitude } } : {}),
            date,
            time,
            done,
            person,
          })
      : undefined;
  const unmark = hover && markedAt ? () => hover.leave(hoverKey) : undefined;
  // An emergency work order is red, whatever kind of work it is (the office, 2026-12-01).
  const emergency = Boolean(row.workOrder?.emergency);
  const differs = row.state !== 'MATCHES';
  const warning = jobberDayTone(row.state);
  // The other kinds of work in its job, drawn on this one card (2026-11-20).
  const more = row.job ? row.job.kinds.length - 1 : 0;

  return (
    <>
    <Popover
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          dragged.reset();
          setSide(popupSide());
        }
      }}
      open={open}
    >
      <PopoverTrigger asChild>
        <button
          ref={card}
          draggable={drag ? true : undefined}
          onDragEnd={drag?.onEnd}
          onDragStart={
            drag
              ? (event) => {
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', label);
                  setOpen(false);
                  drag.onStart();
                }
              : undefined
          }
          onBlur={unmark}
          onFocus={mark}
          onMouseEnter={mark}
          onMouseLeave={unmark}
          className={cn(
            'focus-visible:ring-ring/50 flex w-full min-w-0 items-start gap-1.5 rounded-md border-l-[3px] px-1.5 py-1 text-left text-xs leading-tight outline-none focus-visible:ring-[3px]',
            tone.bar,
            tone.tint,
            isOneSided(row.state) && !work && !item && 'border border-l-[3px] border-dashed',
            item && 'border-primary/60 bg-primary/5',
            work && JOBBER_WORK_CARD,
            emergency && EMERGENCY_CARD,
            (done || group === 'cancelled') && 'opacity-70',
            drag && 'cursor-grab active:cursor-grabbing',
            drag?.moving && 'opacity-40',
            className,
          )}
          style={style}
          type="button"
        >
          {showPerson ? (
            <PersonDisc className={cn('size-4 text-[8px]', work && (person ? 'bg-jobber-visit-foreground text-jobber-visit' : 'border-jobber-visit-foreground/70 text-jobber-visit-foreground'))} name={person} />
          ) : null}
          {done ? <CheckIcon aria-label="Done" className={cn('mt-px size-3 shrink-0', work ? 'text-jobber-visit-foreground' : 'text-success')} /> : null}
          {emergency ? <SirenIcon aria-label="Emergency" className="text-destructive size-3 shrink-0" /> : null}
          {time ? (
            <span className={cn('shrink-0 font-mono text-[10.5px]', work ? 'text-jobber-visit-foreground/80' : 'text-muted-foreground')}>{time.replace(' ', '')}</span>
          ) : null}
          <span className="min-w-0">
            <span
              className={cn(
                'line-clamp-2 min-w-0 font-medium wrap-anywhere',
                work ? 'text-jobber-visit-foreground' : 'text-heading',
                (group === 'cancelled' || row.change?.deleted) && 'line-through',
              )}
            >
              {label}
            </span>
            {/* When they were at the property, by the location timer: on the Day view (2026-12-29). */}
            {item ? null : <OnSiteCardLine className={work ? 'text-jobber-visit-foreground/80' : 'text-muted-foreground'} row={row} />}
          </span>
          {item ? (
            <span className="text-muted-foreground ml-auto shrink-0 text-[9.5px] leading-4 font-semibold uppercase">
              {item.mode === 'test' ? 'Test ' : ''}
              {item.kind === 'TASK' ? 'Task' : 'Event'}
            </span>
          ) : null}
          {/* Put on the calendar before it was approved (2026-12-16: "doesnt matter if approve or not"): it says so. */}
          {row.workOrder && !row.workOrder.approved ? (
            <span className="border-warning/50 bg-warning/15 text-warning ml-auto shrink-0 rounded-full border px-1.5 text-[10px] leading-4 font-semibold whitespace-nowrap">
              Not approved
            </span>
          ) : null}
          {more > 0 ? (
            <span
              aria-label={`and ${more} more ${more === 1 ? 'kind' : 'kinds'} of work in the job`}
              className="text-muted-foreground shrink-0 text-[10.5px] font-semibold"
            >
              +{more}
            </span>
          ) : null}
          {row.change ? (
            // The office changed it in the Schedule's windows and Jobber does not show that yet (2026-12-01).
            <span
              className={cn(
                'ml-auto shrink-0 rounded-sm border px-1 text-[9.5px] leading-4 font-semibold uppercase',
                row.change.status === 'FAILED' || row.change.status === 'ABANDONED'
                  ? 'border-destructive text-destructive'
                  : 'border-warning text-warning',
              )}
            >
              {row.change.mode === 'test'
                ? 'Test change'
                : row.change.status === 'FAILED' || row.change.status === 'ABANDONED'
                  ? 'Not sent'
                  : 'Sending'}
            </span>
          ) : null}
          {differs ? (
            <span
              aria-label={JOBBER_DAY_LABEL[row.state]}
              className={cn(
                'size-1.5 shrink-0 rounded-full',
                !row.change && 'ml-auto',
                warning === 'destructive' ? 'bg-destructive' : 'bg-warning',
              )}
              role="img"
            />
          ) : null}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className={cn(
          'relative flex max-h-(--radix-popover-content-available-height) max-w-[calc(100vw-2rem)] flex-col p-0',
          row.jobber || item || own ? 'w-[300px]' : 'w-80',
          // What is not Jobber's popup has no parts to keep in place: all of it scrolls.
          !((row.jobber || own) && !item) && 'overflow-y-auto',
          away && SCROLLED_AWAY,
        )}
        collisionPadding={POPUP_EDGE_PX}
        side={side}
        style={row.jobber || own ? { left: dragged.offset.x, top: dragged.offset.y } : undefined}
      >
        {item ? (
          <ScheduleItemPopup item={item} onClose={() => setOpen(false)} />
        ) : row.jobber ? (
          <JobberVisitPopup
            date={date}
            done={done || Boolean(row.jobber.completed)}
            more={
              <>
                {row.job ? (
                  <DropdownMenuItem asChild>
                    <Link href={`/jobs/${row.job.id}`}>Open job</Link>
                  </DropdownMenuItem>
                ) : null}
                {row.inspectionId ? (
                  <DropdownMenuItem asChild>
                    <Link href={`/inspections/${row.inspectionId}`}>Open inspection</Link>
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem asChild>
                  <Link href={`/schedule?mode=compare&view=day&date=${date}`}>
                    {work ? 'See it against Jobber' : differs ? JOBBER_DAY_LABEL[row.state] : 'Matches Jobber'}
                  </Link>
                </DropdownMenuItem>
              </>
            }
            onClose={() => setOpen(false)}
            onHandle={dragged.onPointerDown}
            onWindow={(which) => {
              setOpen(false);
              setWindows(true);
              setShown(which);
            }}
            row={row}
            team={team}
            time={time}
          />
        ) : own ? (
          <AppVisitPopup
            date={date}
            done={done}
            more={
              <>
                {row.job ? (
                  <DropdownMenuItem asChild>
                    <Link href={`/jobs/${row.job.id}`}>Open job</Link>
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem asChild>
                  {/* A repair job is not an inspection, and its page is its job page (2026-12-22). */}
                  <Link href={`/inspections/${row.inspectionId}`}>{isWorkOrderVisit(row) ? 'Open job' : 'Open inspection'}</Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link href={`/schedule?mode=compare&view=day&date=${date}`}>See it against Jobber</Link>
                </DropdownMenuItem>
              </>
            }
            // How it stands against Jobber, for as long as Jobber is still in use: said at the
            // foot, with Jobber's reason when a send was refused and the way to send it again.
            note={
              differs ? (
                <div className="bg-muted mx-3 mb-2 shrink-0 space-y-1.5 rounded-md px-3 py-2 text-xs">
                  <p className={warning === 'destructive' ? 'text-destructive' : 'text-warning'}>{JOBBER_DAY_LABEL[row.state]}</p>
                  {row.differences[0] && row.differences[0] !== JOBBER_DAY_LABEL[row.state] ? (
                    <p className="text-muted-foreground">{row.differences[0]}</p>
                  ) : null}
                  {row.canSendToJobber && row.inspectionId ? <SendToJobber inspectionId={row.inspectionId} /> : null}
                </div>
              ) : null
            }
            onClose={() => setOpen(false)}
            onDetails={() => {
              setOpen(false);
              setOwnWindows(true);
              setOwnShown('details');
            }}
            onEdit={() => {
              setOpen(false);
              setOwnWindows(true);
              setOwnShown('edit');
            }}
            // Not for one that is over: a finished visit is not booked again from here.
            onFindTime={
              done
                ? undefined
                : () => {
                    setOpen(false);
                    setOwnWindows(true);
                    setOwnShown('find');
                  }
            }
            onHandle={dragged.onPointerDown}
            kinds={row.job ? row.job.kinds.map((kind) => typeTitle(kind)).join(', ') : typeTitle(row.inspectionType)}
            person={person}
            row={row}
            time={time}
          />
        ) : (
          <>
        <div className={cn('border-l-4 px-4 pt-3 pb-3', tone.bar)}>
          <p className="text-muted-foreground text-xs">
            {work
              ? `Jobber work · ${done ? 'Done' : 'To do'}`
              : `${row.job ? `Job ${row.job.number}` : typeTitle(row.inspectionType)} · ${STATUS_WORDS[group] ?? humanize(row.status)}`}
          </p>
          <p className="text-heading mt-0.5 font-semibold">{label}</p>
          {label !== row.property ? <p className="text-muted-foreground mt-0.5 text-xs">{row.property}</p> : null}
          {row.job ? <p className="text-muted-foreground mt-0.5 text-xs">{row.job.title}</p> : null}
        </div>
        <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-2 border-t px-4 py-3 text-sm">
          {row.job ? (
            <>
              <dt className="text-muted-foreground">Work</dt>
              <dd>{row.job.kinds.map((kind) => typeTitle(kind)).join(', ')}</dd>
            </>
          ) : null}
          <dt className="text-muted-foreground">Team</dt>
          <dd className="flex min-w-0 flex-col gap-1">
            {team.map((name, index) => (
              <span className="flex min-w-0 items-center gap-2" key={name ?? index}>
                <PersonDisc name={name} />
                <span className="truncate">{name ?? 'Unassigned'}</span>
              </span>
            ))}
          </dd>
          <dt className="text-muted-foreground">When</dt>
          <dd>
            {weekdayOf(date)}, {formatScheduledDate(date)} · {time ?? 'Anytime'}
          </dd>
          <dt className="text-muted-foreground">Jobber</dt>
          <dd className="min-w-0">
            <span className={cn(differs ? (warning === 'destructive' ? 'text-destructive' : 'text-warning') : 'text-muted-foreground')}>
              {work ? 'From Jobber, not an inspection' : differs ? JOBBER_DAY_LABEL[row.state] : 'Matches Jobber'}
            </span>
            {differs && row.differences[0] && row.differences[0] !== JOBBER_DAY_LABEL[row.state] ? (
              <span className="text-muted-foreground block text-xs">{row.differences[0]}</span>
            ) : null}
            {row.importNote ? <span className="text-muted-foreground block text-xs">{row.importNote}</span> : null}
          </dd>
        </dl>
        <div className="flex justify-end gap-2 border-t px-4 py-3">
          {row.job ? (
            <Button asChild size="sm" variant="outline">
              <Link href={`/jobs/${row.job.id}`}>Open job</Link>
            </Button>
          ) : null}
          {row.inspectionId && row.canSendToJobber ? <SendToJobber inspectionId={row.inspectionId} /> : null}
          {row.inspectionId ? (
            <Button asChild size="sm">
              <Link href={`/inspections/${row.inspectionId}`}>Open inspection</Link>
            </Button>
          ) : (
            // A Jobber-only visit has no inspection to open. The comparison is
            // where it can be made into one, behind that page's own buttons.
            <Button asChild size="sm" variant="outline">
              <Link href={`/schedule?mode=compare&view=day&date=${date}`}>See it against Jobber</Link>
            </Button>
          )}
        </div>
          </>
        )}
        {/* When they were at the property, by the location timer: read as the popup opens (2026-12-29). */}
        {open && !item ? <OnSitePopupLine date={date} row={row} /> : null}
      </PopoverContent>
    </Popover>
      {windows && row.jobber && !item ? (
        <VisitWindows
          date={date}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            card.current?.focus();
          }}
          onShown={setShown}
          row={row}
          shown={shown}
        />
      ) : null}
      {own && ownWindows ? (
        <AppVisitWindows
          date={date}
          done={done}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            card.current?.focus();
          }}
          onShown={setOwnShown}
          person={person}
          row={row}
          shown={ownShown}
        />
      ) : null}
    </>
  );
}


/**
 * "Send to Jobber" on a work order with a technician and a day here and no
 * visit in Jobber (the office, 2026-12-18: "not booked in jobber should be not
 * like that because we are syncingn unless there is an sync error"): one
 * assigned while assignments stayed in this app, or one Jobber refused. A
 * press queues it; the card then says it is on its way.
 */
function SendToJobber({ inspectionId }: { inspectionId: string }) {
  const send = useSendWorkOrderToJobber();
  return (
    <Button
      disabled={send.isPending}
      onClick={() =>
        send.mutate(inspectionId, {
          onSuccess: () => toast.success('Being sent to Jobber', { description: 'Its Jobber job gets this day and technician in a moment.' }),
          onError: (error) => toast.error(error instanceof Error ? error.message : 'It could not be sent to Jobber.'),
        })
      }
      size="sm"
      type="button"
      variant="outline"
    >
      {send.isPending ? 'Sending…' : 'Send to Jobber'}
    </Button>
  );
}
