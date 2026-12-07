'use client';

import type { AdminInspection } from '@texasrenters/shared';
import { PlusIcon, UserRoundXIcon, XIcon } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';

import { AssignmentDialog } from '@/components/assignment-dialog';
import { ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { isWorkOrderVisit, WorkOrderDialog } from '@/components/work-order-dialog';
import { usePermissions } from '@/lib/auth';
import { formatScheduledDate } from '@/lib/format';
import { typeTitle, typeTone } from '@/lib/inspection-type-tone';
import { jobberClientHref, jobberJobHref } from '@/lib/jobber-jobs';
import { useInspectionWorkOrder, useInspections, useUnassignedCount } from '@/lib/queries';
import { cn } from '@/lib/utils';

import { PersonDisc } from './person-disc';
import { POPUP_EDGE_PX } from './popup-placement';

/** How many the drawer lists; the rest are on the Inspections list it links to. */
const LISTED = 50;

/**
 * Jobber's "Unscheduled" drawer, in the console's terms: the upcoming
 * inspections and work orders nobody is on yet, oldest first. In Jobber they
 * are dragged onto the calendar; here a click opens the visit's card, as a
 * click on one of Jobber's does, and the card assigns it behind the existing
 * assignment dialog -- and with it whatever goes to Jobber.
 *
 * A row used to open the inspection page, a repair work order's too, which
 * read it as an inspection with rooms to walk (the office, 2026-12-08: "when
 * i clicked maintenance it goes to inspection", and then, with Jobber's visit
 * popup: "make it like this").
 *
 * The count is the sidebar's own query (one counted row), so the two cannot
 * disagree; the list is read only while the drawer is open.
 */
export function UnassignedDrawer() {
  const { has } = usePermissions();
  const allowed = has('inspections:read');
  const [open, setOpen] = useState(false);
  const count = useUnassignedCount(allowed).data;

  if (!allowed) return null;

  return (
    <Sheet onOpenChange={setOpen} open={open}>
      <SheetTrigger asChild>
        <Button size="sm" variant="outline">
          <UserRoundXIcon />
          Unassigned
          {count ? (
            <span className="bg-warning/10 text-warning rounded-full px-1.5 font-mono text-[11px] leading-5">
              {count > 99 ? '99+' : count}
            </span>
          ) : null}
        </Button>
      </SheetTrigger>
      <SheetContent className="w-full sm:max-w-md" side="right">
        <SheetHeader>
          <SheetTitle>
            Unassigned{count ? <span className="text-muted-foreground font-normal"> · {count}</span> : null}
          </SheetTitle>
          <SheetDescription>
            Upcoming inspections and work orders nobody is on yet, oldest first. Open one to assign it.
          </SheetDescription>
        </SheetHeader>
        <SheetBody>
          {/* Mounted only while the drawer is open, so the list is only read then. */}
          <UnassignedList onOpen={() => setOpen(false)} />
        </SheetBody>
        <SheetFooter>
          <Button asChild variant="outline">
            <Link href="/inspections?tech=unassigned&day=all" onClick={() => setOpen(false)}>
              All of them on Inspections
            </Link>
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

const placeOf = (inspection: AdminInspection) =>
  `${inspection.propertywareBuilding?.name ?? 'Property snapshot'}${
    inspection.propertywareUnit?.name ? ` · ${inspection.propertywareUnit.name}` : ''
  }`;

function UnassignedList({ onOpen }: { onOpen: () => void }) {
  const list = useInspections({ unassignedOnly: true, page: 1, pageSize: LISTED, scheduledOrder: 'asc' });
  // One card at a time, as Jobber's: opening another puts the first away.
  const [cardId, setCardId] = useState<string | null>(null);
  const [assigning, setAssigning] = useState<AdminInspection | null>(null);
  const [workOrderId, setWorkOrderId] = useState<string | null>(null);

  if (list.isError) return <ErrorState className="border-0" error={list.error} retry={() => void list.refetch()} />;
  if (list.isLoading)
    return (
      <div className="flex flex-col gap-2">
        {Array.from({ length: 5 }, (_, index) => (
          <Skeleton className="h-14 rounded-lg" key={index} />
        ))}
      </div>
    );

  const items = list.data?.items ?? [];
  if (!items.length)
    return <p className="text-muted-foreground py-6 text-sm">Every upcoming inspection and work order has somebody on it.</p>;

  return (
    <>
      <ul className="flex flex-col gap-1.5 pb-2">
        {items.map((inspection) => {
          const tone = typeTone(inspection.inspectionType);
          return (
            <li key={inspection.id}>
              <Popover onOpenChange={(next) => setCardId(next ? inspection.id : null)} open={cardId === inspection.id}>
                <PopoverTrigger asChild>
                  <button
                    className={cn(
                      'focus-visible:ring-ring/50 flex w-full flex-col gap-0.5 rounded-md border-l-[3px] px-3 py-2 text-left outline-none focus-visible:ring-[3px]',
                      tone.bar,
                      tone.tint,
                    )}
                    type="button"
                  >
                    <span className="text-heading truncate text-sm font-medium">{placeOf(inspection)}</span>
                    <span className="text-muted-foreground text-xs">
                      {typeTitle(inspection.inspectionType)} · {formatScheduledDate(inspection.scheduledAt)}
                    </span>
                  </button>
                </PopoverTrigger>
                {/* Beside the drawer, where Jobber's opens beside its own list. */}
                <PopoverContent
                  align="start"
                  className="flex max-h-(--radix-popover-content-available-height) w-[300px] max-w-[calc(100vw-2rem)] flex-col p-0"
                  collisionPadding={POPUP_EDGE_PX}
                  side="left"
                >
                  <UnassignedCard
                    inspection={inspection}
                    onAssign={() => {
                      setCardId(null);
                      setAssigning(inspection);
                    }}
                    onClose={() => setCardId(null)}
                    onNavigate={onOpen}
                    onWorkOrder={() => {
                      setCardId(null);
                      setWorkOrderId(inspection.id);
                    }}
                  />
                </PopoverContent>
              </Popover>
            </li>
          );
        })}
      </ul>
      {/* Drawn outside the card, which closes as one opens, and inside the drawer, which stays open under them
          for the next visit: once somebody is on this one it leaves the list. */}
      {assigning ? (
        <AssignmentDialog
          inspectionId={assigning.id}
          onClose={() => setAssigning(null)}
          subject={isWorkOrderVisit(assigning) ? 'work order' : 'inspection'}
        />
      ) : null}
      {workOrderId ? <WorkOrderDialog inspectionId={workOrderId} onClose={() => setWorkOrderId(null)} /> : null}
    </>
  );
}

/**
 * One unassigned visit's card, laid out as Jobber's visit popup (the office,
 * 2026-12-08, with that popup: "make it like this"): the title and "Visit",
 * Details, Team with its add, Location, Start, and the buttons. Only what does
 * something here is drawn -- Jobber's Completed, Find a time and Edit have
 * nothing to act on for a visit nobody is on.
 *
 * Details is the work order window for a work order and the Jobber job's page
 * for an inspection; the inspection page is under "Open inspection". A work order's description is this app's stored copy of
 * what the maintenance app last sent, read once as its card opens.
 */
function UnassignedCard({
  inspection,
  onAssign,
  onClose,
  onNavigate,
  onWorkOrder,
}: {
  inspection: AdminInspection;
  onAssign: () => void;
  onClose: () => void;
  /** A link out of the drawer was followed: the drawer closes behind it. */
  onNavigate: () => void;
  onWorkOrder: () => void;
}) {
  const canAssign = usePermissions().has('inspections:assign');
  const workOrder = isWorkOrderVisit(inspection);
  const read = useInspectionWorkOrder(workOrder ? inspection.id : '');
  const wo = read.data;
  const building = inspection.propertywareBuilding;
  const number = wo?.number ?? inspection.workOrderNumber ?? null;
  const title = [placeOf(inspection), typeTitle(inspection.inspectionType), number ? `#${number}` : null]
    .filter(Boolean)
    .join(' - ');
  const location =
    wo?.address ??
    ([building?.addressLine1, [building?.city, building?.state].filter(Boolean).join(', ')].filter(Boolean).join(' / ') ||
      null);

  return (
    <div className="flex min-h-0 flex-1 flex-col text-sm">
      <div className="flex shrink-0 justify-end px-3 pt-2">
        <button aria-label="Close" className="text-muted-foreground hover:text-heading rounded p-1" onClick={onClose} type="button">
          <XIcon className="size-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 pb-3">
        <div>
          <p className="text-heading leading-snug font-semibold">{title}</p>
          <p className="text-muted-foreground text-xs">Visit</p>
        </div>
        <section>
          <h3 className="font-semibold">Details</h3>
          <p className="mt-0.5">
            {/* Where Jobber's goes: the client's page (the office, 2026-12-08: "it should go here not in inspection").
                The property's page here only where no link names its client. */}
            {inspection.jobberClientId || building ? (
              <Link
                className="text-primary underline underline-offset-2"
                href={inspection.jobberClientId ? jobberClientHref(inspection.jobberClientId) : `/properties/${building!.id}`}
                onClick={onNavigate}
              >
                {placeOf(inspection)}
              </Link>
            ) : (
              <span>{placeOf(inspection)}</span>
            )}
            {/* Jobber's number for the job, as its popup has it ("there should be job number id also"); the job
                made here where Jobber has none. */}
            {inspection.jobberJobNumber ? (
              <>
                {' - '}
                {inspection.jobberJobId ? (
                  <Link className="text-primary underline underline-offset-2" href={jobberJobHref(inspection.jobberJobId)} onClick={onNavigate}>
                    Job #{inspection.jobberJobNumber}
                  </Link>
                ) : (
                  <span>Job #{inspection.jobberJobNumber}</span>
                )}
              </>
            ) : inspection.jobberJobId ? (
              // Its Jobber job, not numbered here yet: one made since this app last read Jobber's jobs.
              <>
                {' - '}
                <Link className="text-primary underline underline-offset-2" href={jobberJobHref(inspection.jobberJobId)} onClick={onNavigate}>
                  Jobber job
                </Link>
              </>
            ) : inspection.job ? (
              <>
                {' - '}
                <Link className="text-primary underline underline-offset-2" href={`/jobs/${inspection.job.id}`} onClick={onNavigate}>
                  Job {inspection.job.number}
                </Link>
              </>
            ) : null}
          </p>
          {/* Cut short as Jobber's is; the whole of it is under Details. */}
          {workOrder && read.isLoading ? <Skeleton className="mt-1 h-10 w-full" /> : null}
          {wo?.description ? (
            <p className="text-muted-foreground mt-1 line-clamp-3 whitespace-pre-line">{wo.description}</p>
          ) : null}
        </section>
        <section>
          <h3 className="font-semibold">Team</h3>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {canAssign ? (
              <button
                aria-label="Add a technician"
                className="text-primary hover:bg-muted inline-flex size-7 items-center justify-center rounded-md border"
                onClick={onAssign}
                type="button"
              >
                <PlusIcon className="size-4" />
              </button>
            ) : null}
            <span className="bg-muted flex min-w-0 items-center gap-1.5 rounded-full py-0.5 pr-2 pl-0.5">
              <PersonDisc name={null} />
              <span className="truncate">Unassigned</span>
            </span>
          </div>
        </section>
        {location ? (
          <section>
            <h3 className="font-semibold">Location</h3>
            <p className="mt-0.5">{location}</p>
          </section>
        ) : null}
        <section>
          <h3 className="font-semibold">Start</h3>
          <p className="mt-0.5">{formatScheduledDate(inspection.scheduledAt)}</p>
          <p>Anytime</p>
        </section>
      </div>
      <div className="flex shrink-0 items-center justify-end gap-1 px-3 pb-3">
        {canAssign ? (
          <Button onClick={onAssign} size="sm" variant="outline">
            Assign
          </Button>
        ) : null}
        {/* Details is never the inspection page (the office, 2026-12-08: "i dont understand why we keep on going
            to inspection page"): the work order's window, or the Jobber job's page. The inspection page is its
            own, plainly named button -- and the only one for an inspection Jobber has no job for. */}
        {!workOrder ? (
          <Button asChild size="sm" variant={inspection.jobberJobId ? 'ghost' : 'default'}>
            <Link href={`/inspections/${inspection.id}`} onClick={onNavigate}>
              Open inspection
            </Link>
          </Button>
        ) : null}
        {workOrder ? (
          <Button onClick={onWorkOrder} size="sm">
            Details
          </Button>
        ) : inspection.jobberJobId ? (
          <Button asChild size="sm">
            <Link href={jobberJobHref(inspection.jobberJobId)} onClick={onNavigate}>
              Details
            </Link>
          </Button>
        ) : null}
      </div>
    </div>
  );
}
