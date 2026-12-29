import {
  ChartColumn,
  Banknote,
  Boxes,
  Building2,
  CalendarClock,
  Landmark,
  CalendarDays,
  CalendarRange,
  CalendarSync,
  Cctv,
  ClipboardCheck,
  ClipboardList,
  Clock,
  DoorOpen,
  FileWarning,
  Gauge,
  Hammer,
  KeyRound,
  ListChecks,
  MapPin,
  BriefcaseBusiness,
  ReceiptText,
  RefreshCw,
  Shapes,
  ToggleRight,
  ShieldCheck,
  UserRound,
  Users,
  UsersRound,
  Wrench,
  type LucideIcon,
} from 'lucide-react';

/**
 * A second level under a nav item, for one filtered view of the same route.
 *
 * Inspections need it: the five types are separate bodies of work with
 * separate histories, and reading a move-out against a mixed list means
 * filtering by hand every time. So do the properties (the office, 2026-12-30):
 * the homes, and the stores, offices and other addresses. These are *not*
 * separate routes — `/inspections/move-out` would be swallowed by the
 * `/inspections/[inspectionId]` segment — so each is the same page carrying a
 * `type` search param, which the list already reads.
 */
export type AdminNavigationChild = {
  title: string;
  /** Value of the `type` search param: an `InspectionType`, or `PLACES_TYPE` under the properties. */
  type: string;
};

export type AdminNavigationItem = {
  title: string;
  href: string;
  icon: LucideIcon;
  /** Shown to anyone holding this permission -- or, given several, any one of them. */
  permission?: string | readonly string[];
  children?: AdminNavigationChild[];
};

export type AdminNavigationGroup = {
  title: string;
  items: AdminNavigationItem[];
};

export type AdminBreadcrumb = {
  title: string;
  href?: string;
};

/**
 * The inspection types, as sidebar sections.
 *
 * Ordered by the tenancy lifecycle — move-in, occupied, back-to-market,
 * move-out — rather than alphabetically, because that is the sequence a
 * property actually moves through. HVAC follows.
 *
 * Not every type is a section. Roof, Supra + lockbox placement and removal, and
 * AC filter delivery were taken out of the sidebar by the office (2026-09-17):
 * they are still types, still listed in the whole list, and a link to one
 * still opens it.
 *
 * Shared by Inspections and Assignments rather than written out twice, so a
 * type cannot appear in one list and be missing from the other.
 */
export const INSPECTION_TYPE_CHILDREN: readonly AdminNavigationChild[] = [
  { title: 'Move-in', type: 'MOVE_IN' },
  { title: 'Occupied', type: 'OCCUPIED' },
  { title: 'Back-to-market', type: 'BACK_TO_MARKET' },
  { title: 'Move-out', type: 'MOVE_OUT' },
  { title: 'HVAC', type: 'HVAC' },
];

/** `/properties?type=places`: the stores, offices and other addresses, beside the homes. */
export const PLACES_TYPE = 'places';
export const PLACES_TITLE = 'Stores, offices & others';

export const adminNavigation: AdminNavigationGroup[] = [
  // Grouped as the console-development canvas draws it (2026-10-09): the day's
  // work, then planning ahead, then the catalogue, then administration. Same
  // pages, same links, same permissions.
  {
    title: 'Overview',
    items: [
      {
        title: 'Dashboard',
        href: '/dashboard',
        icon: Gauge,
        permission: 'dashboard:read',
      },
    ],
  },
  {
    // Headed by what the section is, not by its first page (2026-11-19): a
    // header reading "Inspections" over an item reading "Inspections" looked
    // like the same thing twice, and the same went for Work orders and
    // Properties. The pages keep their names.
    title: 'Field work',
    items: [
      {
        title: 'Inspections',
        href: '/inspections',
        icon: ClipboardCheck,
        permission: 'inspections:read',
        // "All inspections" first, as under Assignments: the header only opens
        // and closes the section, so this is the way to every type at once,
        // including the ones that are not sections of their own.
        children: [{ title: 'All inspections', type: '' }, ...INSPECTION_TYPE_CHILDREN],
      },
      // Assignments was removed (console-development, 2026-10-10): everything it
      // did day to day is on Inspections -- who is on each visit, filtering by
      // technician and type, assigning and reassigning (one or many). Each
      // inspection keeps its own assignment history. /assignments forwards here.
      {
        // The other work booked rather than typed in: the move-outs and move-ins
        // the leases call for (the office, 2026-09-18).
        title: 'Move-ins & move-outs',
        href: '/lease-schedule',
        icon: DoorOpen,
        permission: 'inspections:read',
      },
      {
        // Beside the work rather than under People: this is what the work came
        // to, and the office reads it against the jobs on the same screen. The
        // hours a technician is paid for, read from where they actually were
        // rather than from a button they may have forgotten to press.
        title: 'Timesheet',
        href: '/timesheet',
        icon: Clock,
        permission: 'inspections:read',
      },
      {
        // Beside assignments rather than under People: this answers "where is
        // the work happening now", which is a dispatch question, and it is the
        // assignment list a reader jumps to from it.
        title: 'Technician map',
        href: '/map',
        icon: MapPin,
        // The map is the location surface, so it follows the location grant.
        // Someone who may see the directory but not track people should not be
        // shown a map that will refuse to load for them.
        permission: 'technicians:locate',
      },
      {
        // The technicians' Plix body cameras (2026-12-30). Beside the map: that
        // one says where somebody is, this one what they are looking at.
        title: 'Cameras',
        href: '/cameras',
        icon: Cctv,
        permission: 'cameras:read',
      },
    ],
  },
  {
    // The repair and pest-control work handed over by the maintenance app for
    // the in-house crews (2026-11-12), with the schedule and the reschedule
    // queue beside it (2026-11-19): booking a crew onto a day is the same job
    // whether the visit came from a work order or was typed in. Between
    // Field work and Planning. Work orders is gated as Inspections is -- a
    // work order is filed as one.
    title: 'Scheduling',
    items: [
      {
        title: 'Work orders',
        href: '/work-orders',
        icon: Hammer,
        permission: 'inspections:read',
      },
      {
        // The week by technician, every visit marked against Jobber
        // (console-development). Read-only: it never changes Jobber.
        title: 'Schedule',
        href: '/schedule',
        icon: CalendarDays,
        permission: 'inspections:read',
      },
      {
        // Jobber's Jobs (2026-12-02: "also add a job page"): the jobs the sync
        // has a visit of, each opening a page laid out as Jobber's. Read-only.
        title: 'Jobs',
        href: '/jobs',
        icon: BriefcaseBusiness,
        permission: 'inspections:read',
      },
      {
        // The visits to book again: asked off their day by a technician, not
        // got into, or with a service left undone (2026-10-21). Answered by
        // whoever manages inspections or publishes the plan.
        title: 'Reschedules',
        href: '/reschedules',
        icon: CalendarSync,
        permission: ['inspections:manage', 'planning:publish'],
      },
    ],
  },
  {
    title: 'Planning',
    items: [
      {
        // A published plan *is* a quarter of assignments, and this is where
        // they are laid out before they exist.
        title: 'Benefit package plan',
        href: '/planning',
        icon: CalendarRange,
        permission: 'planning:read',
      },
      {
        // The office's own grouping of the properties into days (2026-09-30),
        // which a quarter is then built from. Its own route rather than under
        // /planning, which would light up the plan's item as well.
        title: 'TBP group maker',
        href: '/group-maker',
        icon: Shapes,
        permission: 'planning:read',
      },
    ],
  },
  {
    title: 'Portfolio',
    items: [
      {
        // The office, 2026-12-30: "let's name it properties & addresses then
        // below that we have two tabs" -- the homes, and every other address
        // work is done at or a stop is made at.
        title: 'Properties & addresses',
        href: '/properties',
        icon: Building2,
        permission: 'properties:read',
        children: [
          { title: 'Properties', type: '' },
          { title: PLACES_TITLE, type: PLACES_TYPE },
        ],
      },
      {
        title: 'Tenants',
        href: '/tenants',
        icon: Users,
        // Same permission as Properties: a tenancy is a fact about a property,
        // and anyone who may see the property may see who is in it.
        permission: 'properties:read',
      },
    ],
  },
  {
    // The visits billed in Jobber and the payments recorded against them
    // (2026-11-05). Their own permission: money is not every reader's.
    title: 'Billing',
    items: [
      { title: 'Invoices', href: '/invoices', icon: ReceiptText, permission: 'invoices:read' },
      { title: 'Payments', href: '/payments', icon: Banknote, permission: 'invoices:read' },
      // The office's revenue monitoring, rebuilt from its Actual vs Budget workbook (2026-11-17). Money, so
      // the invoices' permission.
      { title: 'Actual vs Budget', href: '/actual-vs-budget', icon: ChartColumn, permission: 'invoices:read' },
    ],
  },
  {
    // What the office stocks and every movement of it (2026-11-19, phase 1 of the inventory and purchasing
    // plan), and the purchase requisitions that ask for more of it (phase 2). Each its own permission.
    title: 'Stock',
    items: [
      { title: 'Inventory', href: '/inventory', icon: Boxes, permission: 'inventory:read' },
      { title: 'Purchasing', href: '/purchasing', icon: ClipboardList, permission: 'purchasing:request' },
    ],
  },
  {
    title: 'Admin',
    items: [
      {
        title: 'Technicians',
        href: '/technicians',
        icon: UsersRound,
        permission: 'technicians:read',
      },
      { title: 'Users', href: '/users', icon: UserRound, permission: 'users:read' },
      { title: 'Roles', href: '/roles', icon: KeyRound, permission: 'roles:read' },
      // The office's own checklists, where Jobber keeps its: behind the gear (2026-12-22). A setting, so
      // for whoever manages visits; somebody who only reads them still sees a checklist on its visit.
      { title: 'Checklists', href: '/checklists', icon: ListChecks, permission: 'inspections:manage' },
    ],
  },
  {
    // Flat items rather than a collapsible section with sub-items. The sub-item
    // mechanism exists for filtered views of one route, which is what the
    // inspection types are; these are two separate pages, and modelling them as
    // children would mean generalising `?type=` children into route children to
    // produce a menu that reads worse than Admin's does beside it.
    title: 'IT tools',
    items: [
      {
        title: 'API',
        href: '/it-tools/api',
        icon: Wrench,
        permission: 'system:manage',
      },
      {
        title: 'API clients',
        href: '/it-tools/api-clients',
        icon: KeyRound,
        permission: 'system:manage',
      },
      {
        title: 'Error log',
        href: '/it-tools/logs',
        icon: FileWarning,
        permission: 'system:manage',
      },
      {
        title: 'Switches',
        href: '/it-tools/switches',
        icon: ToggleRight,
        permission: 'system:manage',
      },
    ],
  },
  {
    title: 'Integrations',
    items: [
      {
        title: 'Propertyware',
        href: '/integrations/propertyware',
        icon: RefreshCw,
        permission: 'integrations:read',
      },
      {
        title: 'Jobber',
        href: '/integrations/jobber',
        icon: CalendarClock,
        permission: 'integrations:read',
      },
      {
        title: 'Xero',
        href: '/integrations/xero',
        icon: Landmark,
        permission: 'integrations:read',
      },
      {
        title: 'Providers',
        href: '/integrations/providers',
        icon: ShieldCheck,
        permission: 'integrations:read',
      },
    ],
  },
];

function normalizePathname(pathname: string) {
  const path = pathname.split(/[?#]/u, 1)[0]?.replace(/\/+$/u, '') ?? '';
  return path || '/';
}

export function isAdminNavigationItemActive(pathname: string, href: string) {
  const current = normalizePathname(pathname);
  const target = normalizePathname(href);
  return current === target || current.startsWith(`${target}/`);
}

export function getVisibleAdminNavigation(hasPermission: (permission: string) => boolean) {
  return adminNavigation
    .map((group) => ({
      ...group,
      items: group.items.filter(
        (item) => item.permission === undefined || [item.permission].flat().some(hasPermission),
      ),
    }))
    .filter((group) => group.items.length > 0);
}

function detailTitle(item: AdminNavigationItem) {
  const singular: Record<string, string> = {
    'API clients': 'Client detail',
    Assignments: 'Assignment detail',
    Inspections: 'Inspection detail',
    'Properties & addresses': 'Property detail',
    Technicians: 'Technician detail',
    Users: 'User detail',
  };
  return singular[item.title] ?? 'Detail';
}

/**
 * The child view currently open, if any.
 *
 * Keyed off the search param rather than the path, so it is only ever active on
 * the list itself — opening one inspection leaves the parent highlighted and no
 * child, which is correct: a detail page belongs to no single type filter.
 */
export function activeNavigationChild(
  item: AdminNavigationItem,
  pathname: string,
  type: string | null,
) {
  if (!item.children) return undefined;
  if (normalizePathname(pathname) !== normalizePathname(item.href)) return undefined;
  // No type means the unfiltered list, which is a child in its own right where
  // one is declared. Falling through to `undefined` would leave the section
  // open with nothing in it highlighted.
  return item.children.find((child) => child.type === (type ?? ''));
}

/** `/inspections?type=MOVE_OUT` for a child, `/inspections` for the parent. */
export function navigationChildHref(item: AdminNavigationItem, child: AdminNavigationChild) {
  // An empty type is the unfiltered list, and `?type=` is not that — it is a
  // blank filter the page would forward to an API that rejects it.
  if (!child.type) return item.href;
  return `${item.href}?type=${encodeURIComponent(child.type)}`;
}

/**
 * @param type - Value of the `type` search param, so a child view reads as
 *   `Inspections / Move-out` rather than as an unlabelled filter on the list.
 */
export function getAdminBreadcrumbs(pathname: string, type?: string | null): AdminBreadcrumb[] {
  const normalized = normalizePathname(pathname);
  const item = adminNavigation
    .flatMap((group) => group.items)
    .filter((candidate) => isAdminNavigationItemActive(normalized, candidate.href))
    .sort((left, right) => right.href.length - left.href.length)[0];

  if (!item) return [{ title: 'Administration' }];
  if (normalized === normalizePathname(item.href)) {
    const child = activeNavigationChild(item, normalized, type ?? null);
    return child
      ? [{ title: item.title, href: item.href }, { title: child.title }]
      : [{ title: item.title }];
  }

  const remainder = normalized
    .slice(normalizePathname(item.href).length)
    .split('/')
    .filter(Boolean);
  const breadcrumbs: AdminBreadcrumb[] = [{ title: item.title, href: item.href }];

  if (remainder[0] === 'new') return [...breadcrumbs, { title: 'Create' }];

  breadcrumbs.push({
    title: detailTitle(item),
    href: remainder.length > 1 ? `${item.href}/${remainder[0]}` : undefined,
  });

  if (remainder.length > 1) {
    const finalTitle: Record<string, string> = {
      'charge-report': 'Charge report',
      'floor-plan': 'Floor plan',
    };
    breadcrumbs.push({ title: finalTitle[remainder.at(-1) ?? ''] ?? 'Detail' });
  }

  return breadcrumbs;
}
