'use client';

import {
  applyGroupOps,
  diffGroupOps,
  mapOpStops,
  type GroupTemplateEditor,
  type GroupTemplateOp,
  type PackageChangeGroup,
} from '@texasrenters/shared';
import { useQueryClient } from '@tanstack/react-query';
import { ArchiveIcon, ArchiveRestoreIcon, CalendarSyncIcon, EllipsisIcon, PlusIcon, ShapesIcon, StarIcon } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { PageHeader } from '@/components/page-header';
import { EmptyState, ErrorState, PageSkeleton } from '@/components/states';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { ApiError } from '@/lib/api';
import { useAuth, usePermissions } from '@/lib/auth';
import {
  planningKeys,
  postGroupTemplateOps,
  readGroupTemplate,
  useGroupMakerProperties,
  useGroupTemplate,
  useGroupTemplateChanges,
  useGroupTemplateMutations,
  useGroupTemplates,
  readNotBookedGroups,
  usePlanNotBooked,
  usePlanQuarters,
  type GroupTemplateInput,
} from '@/lib/planning-queries';
import { useUrlState } from '@/lib/url-state';
import { cn } from '@/lib/utils';

import { ArchivedTemplatesDialog } from './archived-templates-dialog';
import {
  DEFAULT_MAP_DISPLAY,
  GroupFilePicker,
  MapDisplayOptions,
  type LoadedGroupFile,
  type MapDisplay,
} from './group-file-view';
import {
  liveGroupsOf,
  liveGroupsOfTemplate,
  makerProperties,
  rowsToMatch,
  stateFromMatchedFile,
  stateFromTemplate,
  templateFromGroups,
  templateInput,
  visibleGroups,
} from './group-maker';
import { DEFAULT_MINUTES_PER_PROPERTY, type ManualState } from './manual-grouping';
import { ManualGroupingView, type ManualLiveControls } from './manual-grouping-view';
import { changesSince, NOTHING_REMOVED, removedBy, type RemovedSince } from './package-changes';
import { PackageChangesPanel } from './package-changes-panel';
import { TemplateSync, type SyncStatus } from './template-sync';
import { useTemplateLive } from './use-template-live';
import { zoneTerritories } from './zone-territories';

/** The template open for editing. */
interface Editor {
  /** Remounts the map and its history when a different template opens. */
  key: string;
  templateId: string;
  name: string;
  initial: { state: ManualState; activeId: null; minutesPerProperty: number };
}

/** How a new template starts. */
type StartFrom = 'blank' | 'copy' | 'file';

/** How long after the last keystroke a template's new name goes out. */
const NAME_DEBOUNCE_MS = 600;

/** The server saying no -- archived, refused, not found -- rather than the network failing: said once, not retried. */
function refusal(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  return error.status >= 400 && error.status < 500 && ![401, 408, 429].includes(error.status) ? error.message : null;
}

/** "Maria Santos" as "MS", for the little badges of who else is here. */
const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join('');

/**
 * The TBP Property Group maker (the office, 2026-09-30): "once we create all
 * the groupings we can then save it as template for the TBP".
 *
 * The manual grouping tool, over every enrolled property the database holds
 * rather than a file, saved to the server as a group template. Live since
 * 2026-10-01 ("if someone logged in and they are working also for the same
 * template I want to see the changes real time"): every change is saved as it
 * is made and appears at once for everyone else with the template open, who
 * are shown with the group each is building. There is no Save button any more.
 */
export function GroupMakerView() {
  const { has } = usePermissions();
  const { profile } = useAuth();
  const canChange = has('planning:publish');
  const client = useQueryClient();
  const [url, setUrl] = useUrlState({ template: '', notBooked: '' });
  const properties = useGroupMakerProperties();
  /**
   * Which properties are offered: every enrolled one, or only a quarter's whose
   * visit is not booked yet -- what a Rebuild lays out -- to draw a template for
   * the rest of a quarter (the office, 2026-10-15: "unschedule all tbp ... so we
   * can regroup them using the tbp group maker").
   */
  const plans = usePlanQuarters();
  const quarters = useMemo(
    () =>
      (plans.data ?? [])
        .filter((plan) => plan.status !== 'CANCELLED')
        .sort((left, right) => right.quarterYear - left.quarterYear || right.quarterNumber - left.quarterNumber)
        .slice(0, 3)
        .map((plan) => ({ id: plan.id, label: `Q${plan.quarterNumber} ${plan.quarterYear}` })),
    [plans.data],
  );
  const notBooked = usePlanNotBooked(url.notBooked || null);
  const templates = useGroupTemplates();
  const mutations = useGroupTemplateMutations();

  const made = useMemo(() => (properties.data ? makerProperties(properties.data.properties) : null), [properties.data]);
  /** The rows offered when a quarter is chosen: its properties not booked yet that the maker can place. */
  const offered = useMemo(() => {
    if (!url.notBooked || !notBooked.data || !made) return null;
    const rows = notBooked.data.buildingIds.flatMap((buildingId) => {
      const row = made.rowOf.get(buildingId);
      return row === undefined ? [] : [row];
    });
    return { rows: new Set(rows), unplaceable: notBooked.data.buildingIds.length - rows.length };
  }, [made, notBooked.data, url.notBooked]);
  const listed = templates.data;
  const usable = useMemo(() => (listed ?? []).filter((template) => !template.archivedAt), [listed]);
  const archived = useMemo(() => (listed ?? []).filter((template) => template.archivedAt), [listed]);
  const [editor, setEditor] = useState<Editor | null>(null);
  /**
   * The one in the address, else the one already open, else the active one,
   * else the newest. The one already open before the newest: unarchiving a
   * template makes it the newest, and it took the place of the one somebody
   * was working on (2026-12-19).
   */
  const openId =
    url.template && (!listed || usable.some((template) => template.id === url.template))
      ? url.template
      : (usable.find((template) => template.id === editor?.templateId) ??
          usable.find((template) => template.isActive) ??
          usable[0])?.id ?? null;
  const open = usable.find((template) => template.id === openId) ?? null;
  const detail = useGroupTemplate(openId);

  const [display, setDisplay] = useState<MapDisplay>(DEFAULT_MAP_DISPLAY);
  const zones = useMemo(() => (display.zones && made ? zoneTerritories(made.rows) : []), [display.zones, made]);

  const [status, setStatus] = useState<SyncStatus>({ kind: 'saved' });
  const [editors, setEditors] = useState<GroupTemplateEditor[]>([]);

  /** The live copy: what goes out, what comes in, and what this browser last showed. */
  const engine = useRef<TemplateSync | null>(null);
  const controls = useRef<ManualLiveControls | null>(null);
  /** The groups as the view last reported or was given them, in its row numbers. */
  const lastKnown = useRef<ManualState>({ groups: [] });
  const minutes = useRef(DEFAULT_MINUTES_PER_PROPERTY);
  /** Whether the view has reported once: before it has, changes wait for it. */
  const viewReady = useRef(false);
  const waiting = useRef<GroupTemplateOp<string>[][]>([]);
  const nameTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  /**
   * Who left the package and who joined, under the open template (2026-10-15).
   * Not read under a quarter's filter, where the panel is hidden: drawing Q4's
   * templates that way still asked for it after every edit, and each read is
   * billed by Mapbox.
   */
  const changes = useGroupTemplateChanges(editor?.templateId ?? null, !offered);
  /**
   * The package changes are read once, when the template opens, and again only
   * on Refresh. They used to be read again 1.5 s after every saved edit, and
   * each read timed every newcomer's suggestions through Mapbox: drawing the Q4
   * templates on 15 October 2026 cost $764 that way. What happens since is
   * applied to the one read instead (`changesSince`): who is in a group now,
   * and what was taken out or deleted, by this person or anyone else.
   */
  const [grouped, setGrouped] = useState<ReadonlySet<string>>(() => new Set());
  const [removed, setRemoved] = useState<RemovedSince>(NOTHING_REMOVED);
  const shownChanges = useMemo(
    () => (changes.data ? changesSince(changes.data, grouped, removed) : null),
    [changes.data, grouped, removed],
  );

  /** The groups as this browser now has them, and who is in one: a newcomer put in a group leaves the panel. */
  const know = useCallback((state: ManualState, buildingOf: ReadonlyMap<number, string>) => {
    lastKnown.current = state;
    const now = new Set(liveGroupsOf(state, buildingOf).groups.flatMap((group) => group.stops));
    setGrouped((was) => (was.size === now.size && [...now].every((id) => was.has(id)) ? was : now));
  }, []);

  /** Somebody else's batch, or the one that catches this copy up, made to what this person sees. */
  const applyToView = useCallback(
    (ops: GroupTemplateOp<string>[]) => {
      if (!made) return;
      if (!viewReady.current || !controls.current) {
        waiting.current.push(ops);
        return;
      }
      for (const op of ops) {
        if (op.type !== 'template.update') continue;
        if (op.name !== undefined) setEditor((was) => (was ? { ...was, name: op.name! } : was));
        if (op.minutesPerProperty !== undefined) {
          minutes.current = op.minutesPerProperty;
          controls.current.setMinutes(op.minutesPerProperty);
        }
      }
      // Before the map's share is taken: a leaver someone took out is not drawn, and this is its only trace.
      setRemoved((was) => removedBy(was, ops));
      const rows = mapOpStops(
        ops.filter((op) => op.type !== 'template.update'),
        (building) => made.rowOf.get(building),
      );
      if (!rows.length) return;
      know({ groups: applyGroupOps(lastKnown.current, rows).groups }, made.buildingOf);
      controls.current.rebase((state) => ({ groups: applyGroupOps(state, rows).groups }));
    },
    [know, made],
  );

  /**
   * Opened when a different template arrives -- never again for the same one:
   * from then on it is kept up to date live.
   */
  useEffect(() => {
    const template = detail.data;
    if (!template || !made || template.id !== openId) return;
    if (editor?.templateId === template.id) return;
    // A member the map cannot draw -- left the package, or no position -- is
    // listed in the package panel, with its group and why (2026-10-15).
    const { state } = stateFromTemplate(template, made.rowOf);
    engine.current?.close();
    viewReady.current = false;
    waiting.current = [];
    know(state, made.buildingOf);
    // Opening a template is when its package changes are read: afresh, even for one opened before.
    setRemoved(NOTHING_REMOVED);
    void client.invalidateQueries({ queryKey: planningKeys.groupTemplateChanges(template.id) });
    minutes.current = template.minutesPerProperty;
    engine.current = new TemplateSync({
      base: liveGroupsOfTemplate(template),
      revision: template.revision,
      post: (batchId, ops) => postGroupTemplateOps(template.id, batchId, ops),
      fetch: async () => {
        const fresh = await readGroupTemplate(template.id);
        client.setQueryData(planningKeys.groupTemplate(fresh.id), fresh);
        setEditor((was) => (was && was.templateId === fresh.id ? { ...was, name: fresh.name } : was));
        if (fresh.minutesPerProperty !== minutes.current) {
          minutes.current = fresh.minutesPerProperty;
          controls.current?.setMinutes(fresh.minutesPerProperty);
        }
        return { groups: liveGroupsOfTemplate(fresh), revision: fresh.revision };
      },
      view: () => liveGroupsOf(lastKnown.current, made.buildingOf),
      applyToView,
      visible: (groups) => visibleGroups(groups, made.rowOf),
      onStatus: (next) => {
        setStatus(next);
        if (next.kind === 'refused') toast.warning('A change was not saved', { description: `${next.message} The template was read again.` });
      },
      newId: () => crypto.randomUUID(),
      refused: refusal,
    });
    setStatus({ kind: 'saved' });
    setEditor({
      key: `${template.id}:${Date.now()}`,
      templateId: template.id,
      name: template.name,
      initial: { state, activeId: null, minutesPerProperty: template.minutesPerProperty },
    });
  }, [applyToView, client, detail.data, editor, know, made, openId]);

  useEffect(() => () => engine.current?.close(), []);

  /** What this person did, worked out from the groups before and after it, and sent. */
  const onViewChange = useCallback(
    (snapshot: { state: ManualState; minutesPerProperty: number }) => {
      if (!made) return;
      if (!viewReady.current) {
        viewReady.current = true;
        know(snapshot.state, made.buildingOf);
        minutes.current = snapshot.minutesPerProperty;
        for (const ops of waiting.current.splice(0)) applyToView(ops);
        return;
      }
      const ops: GroupTemplateOp<string>[] = [];
      if (snapshot.minutesPerProperty !== minutes.current) {
        minutes.current = snapshot.minutesPerProperty;
        if (snapshot.minutesPerProperty >= 5 && snapshot.minutesPerProperty <= 240)
          ops.push({ type: 'template.update', minutesPerProperty: snapshot.minutesPerProperty });
      }
      ops.push(...diffGroupOps(liveGroupsOf(lastKnown.current, made.buildingOf), liveGroupsOf(snapshot.state, made.buildingOf)));
      know(snapshot.state, made.buildingOf);
      if (canChange && ops.length) {
        engine.current?.local(ops);
        setRemoved((was) => removedBy(was, ops));
      }
    },
    [applyToView, canChange, know, made],
  );

  /**
   * A change from the package panel: made to the map as a click there would
   * make it, and sent the same way. A leaver is not drawn, so taking it out
   * changes only the saved template.
   */
  const applyFromPanel = useCallback(
    (ops: GroupTemplateOp<string>[]) => {
      if (!made || !canChange) return;
      const rows = mapOpStops(ops, (building) => made.rowOf.get(building));
      if (rows.length) {
        know({ groups: applyGroupOps(lastKnown.current, rows).groups }, made.buildingOf);
        controls.current?.rebase((state) => ({ groups: applyGroupOps(state, rows).groups }));
      }
      engine.current?.local(ops);
      setRemoved((was) => removedBy(was, ops));
    },
    [canChange, know, made],
  );

  const addToGroup = (buildingId: string, group: PackageChangeGroup) => {
    applyFromPanel([{ type: 'stop.add', groupId: group.id, stop: buildingId }]);
    toast.success(`Added to ${group.name}`, {
      description: 'It goes last in the group’s order: move it on the map if it belongs earlier.',
    });
  };

  const takeOut = (buildingId: string, group: PackageChangeGroup) => {
    applyFromPanel([{ type: 'stop.remove', stop: buildingId }]);
    toast.success(`Taken out of ${group.name}`);
  };

  const live = useTemplateLive(editor?.templateId ?? null, {
    onOps: (event) => engine.current?.received(event),
    onPresence: setEditors,
    onJoined: (revision) => engine.current?.resyncFrom(revision),
    onReplaced: (event) => {
      // The list alone, as after this person's own change: never the open template's billed package changes.
      void client.invalidateQueries({ queryKey: planningKeys.groupTemplates, exact: true });
      if (event.reason === 'ARCHIVED') {
        toast.info(`${event.by.name} archived this template`, { description: 'It is no longer offered when a quarter is built.' });
        engine.current?.close();
        setEditor(null);
        setUrl({ template: '' });
      } else if (event.reason === 'SAVED') engine.current?.resyncFrom();
    },
  });

  /** Who else is building which group, by group id: not this person. */
  const others = useMemo(() => editors.filter((entry) => entry.userId !== profile?.id), [editors, profile?.id]);
  const editingBy = useMemo(() => {
    const byGroup = new Map<string, string[]>();
    for (const entry of others) if (entry.groupId) byGroup.set(entry.groupId, [...(byGroup.get(entry.groupId) ?? []), entry.name]);
    return byGroup;
  }, [others]);
  const liveView = useMemo(
    () => ({ controls, editingBy, onActiveChange: live.focus }),
    [editingBy, live.focus],
  );

  // Leaving while a change is still on its way asks first.
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (engine.current?.pending) event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  /** Something that would drop a change still on its way waits for it. */
  const whenSaved = (action: () => void) => {
    if (engine.current?.pending) {
      toast.info('Still saving your last change', { description: 'Try again in a moment.' });
      return;
    }
    action();
  };

  const openTemplate = (id: string) =>
    whenSaved(() => {
      engine.current?.close();
      setEditor(null);
      setUrl({ template: id });
    });

  const rename = (name: string) => {
    if (!editor) return;
    setEditor({ ...editor, name });
    clearTimeout(nameTimer.current);
    const trimmed = name.trim();
    if (!canChange || !trimmed || trimmed.length > 80) return;
    nameTimer.current = setTimeout(() => engine.current?.local([{ type: 'template.update', name: trimmed }]), NAME_DEBOUNCE_MS);
  };

  const [creating, setCreating] = useState(false);
  // A quarter's unscheduled visits made into a template in one step (2026-10-15).
  const [regrouping, setRegrouping] = useState(false);
  const [regroupPending, setRegroupPending] = useState(false);
  const [archiving, setArchiving] = useState(false);
  // The archived templates, to bring one back (2026-12-19).
  const [showingArchived, setShowingArchived] = useState(false);

  const create = async (name: string, from: StartFrom, loaded: LoadedGroupFile | null) => {
    if (!made) return;
    let groups: GroupTemplateInput['groups'] = [];
    let minutesPerProperty = minutes.current;
    if (from === 'copy') {
      groups = templateInput(lastKnown.current, made.buildingOf, name, minutesPerProperty).groups;
    } else if (from === 'file' && loaded) {
      try {
        const { matches } = await mutations.match.mutateAsync(rowsToMatch(loaded.file));
        const matched = stateFromMatchedFile(loaded.file, matches, made.rowOf);
        groups = templateInput(matched.state, made.buildingOf, name, minutesPerProperty).groups;
        const missed = matched.unmatched + matched.ambiguous;
        toast.info(`${matched.matched.toLocaleString()} properties placed from ${loaded.name}`, {
          description: `${
            missed
              ? `${missed.toLocaleString()} ${missed === 1 ? 'row' : 'rows'} matched no single enrolled property by address and ${missed === 1 ? 'is' : 'are'} left in no group. `
              : ''
          }${matched.repeated ? `${matched.repeated.toLocaleString()} more were other units of a building already placed.` : ''}`,
        });
      } catch (error) {
        toast.error('The file could not be matched to the properties', {
          description: error instanceof Error ? error.message : undefined,
        });
        return;
      }
    } else minutesPerProperty = DEFAULT_MINUTES_PER_PROPERTY;
    mutations.create.mutate(
      { name, minutesPerProperty, groups },
      {
        onSuccess: (created) => {
          setCreating(false);
          engine.current?.close();
          setEditor(null);
          setUrl({ template: created.id });
          toast.success(`${created.name} created`, {
            description: 'Click properties into groups on the map. Every change is saved as you make it.',
          });
        },
        onError: (error) => toast.error('The template was not created', { description: error.message }),
      },
    );
  };

  /**
   * A template of every property -- the year-round one -- open under a
   * quarter's filter: the quarter's properties are all inside its groups, so
   * the map shows everything and the filter seems to do nothing (2026-10-15:
   * "make sure it should show all the Q4 unscheduled ... and just the Q4").
   * Told so, with the way to a template of the quarter's own.
   */
  const wholeYear = Boolean(
    offered &&
      editor &&
      made &&
      // Nearly every enrolled property in a group: a quarter's own template, a
      // few of whose visits were booked since, never comes close.
      editor.initial.state.groups.reduce((total, group) => total + group.stops.length, 0) >= made.rows.length * 0.9 &&
      editor.initial.state.groups.some((group) => group.stops.some((row) => !offered.rows.has(row))),
  );

  /**
   * A quarter's unscheduled visits grouped by the build's own rules and saved
   * as a new template, opened with only those visits offered (the office,
   * 2026-10-15: "we should have a way on the tbp group maker too to regroup
   * those unscheduled visits for the Q4"). The office changes it as they like,
   * then rebuilds the quarter from it.
   */
  const regroup = async (planId: string, name: string, start: RegroupStart) => {
    setRegroupPending(true);
    try {
      const suggested = await readNotBookedGroups(planId);
      if (!suggested.groups.length) {
        toast.info(`${suggested.quarter} has no unscheduled visits to group`);
        return;
      }
      // By hand (the office, 2026-10-15: "so I can manually regroup them"):
      // the quarter's unscheduled properties on the map, in no group yet.
      const created = await mutations.create.mutateAsync(
        start === 'grouped'
          ? templateFromGroups(name, suggested.groups, DEFAULT_MINUTES_PER_PROPERTY)
          : { name: name.trim(), minutesPerProperty: DEFAULT_MINUTES_PER_PROPERTY, groups: [] },
      );
      setRegrouping(false);
      engine.current?.close();
      setEditor(null);
      setUrl({ template: created.id, notBooked: planId });
      const properties = suggested.groups.reduce((total, group) => total + group.buildingIds.length, 0);
      const unplaced = suggested.withoutPosition;
      const then = `Then on the Benefit package plan, Rebuild ${suggested.quarter} from “${created.name}” and Publish the rest.`;
      toast.success(
        start === 'grouped'
          ? `${created.name}: ${suggested.groups.length.toLocaleString()} days from ${suggested.visits.toLocaleString()} visits`
          : `${created.name}: ${properties.toLocaleString()} properties to group`,
        {
          description: `${
            start === 'grouped'
              ? 'Move properties between groups here if you like.'
              : `Only ${suggested.quarter}’s unscheduled visits are on the map. Click them into groups; every change is saved as you make it.`
          } ${then}${
            unplaced
              ? ` ${unplaced.toLocaleString()} ${unplaced === 1 ? 'visit has' : 'visits have'} no position, so ${
                  unplaced === 1 ? 'it is' : 'they are'
                } not on the map; a Rebuild still places ${unplaced === 1 ? 'it' : 'them'}.`
              : ''
          }`,
          duration: 15_000,
        },
      );
    } catch (error) {
      toast.error('The template was not made', { description: error instanceof Error ? error.message : undefined });
    } finally {
      setRegroupPending(false);
    }
  };

  const archive = () => {
    if (!editor) return;
    mutations.archive.mutate(editor.templateId, {
      onSuccess: (template) => {
        setArchiving(false);
        engine.current?.close();
        setEditor(null);
        setUrl({ template: '' });
        toast.success(`${template.name} archived`, {
          description: 'Quarters built from it keep their days. To bring it back: More, then Archived templates.',
        });
      },
      onError: (error) => toast.error('The template was not archived', { description: error.message }),
    });
  };

  const unarchive = (id: string) => {
    mutations.unarchive.mutate(id, {
      onSuccess: (template) => {
        // Left open while there are more to bring back.
        if (archived.length <= 1) setShowingArchived(false);
        toast.success(`${template.name} is back`, {
          description: 'It can be opened here and chosen for a quarter again, with every group as it was.',
        });
      },
      onError: (error) => toast.error('The template was not unarchived', { description: error.message }),
    });
  };

  const setActive = (active: boolean) => {
    if (!open) return;
    mutations.setActive.mutate(
      { id: open.id, active },
      {
        onSuccess: (template) =>
          toast.success(active ? `${template.name} is the active template` : `${template.name} is no longer active`, {
            description: active
              ? 'The daily planner builds each new quarter from it. A quarter already built keeps its own grouping.'
              : 'The daily planner builds new quarters with its own grouping.',
          }),
        onError: (error) => toast.error('Not changed', { description: error.message }),
      },
    );
  };

  // The title before anything loads (console-development): a page that lost its
  // name while it loaded or failed left nothing saying where you were.
  const header = (
    <PageHeader
      actions={
        <>
          {usable.length ? (
            <Select onValueChange={openTemplate} value={openId ?? undefined}>
              <SelectTrigger aria-label="Template" className="w-56" size="sm">
                <SelectValue placeholder="Choose a template" />
              </SelectTrigger>
              <SelectContent>
                {usable.map((template) => (
                  <SelectItem key={template.id} value={template.id}>
                    {template.name}
                    {template.isActive ? ' · active' : ''}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          {canChange && quarters.length ? (
            <Button onClick={() => whenSaved(() => setRegrouping(true))} size="sm" variant="outline">
              <CalendarSyncIcon />
              Regroup unscheduled visits
            </Button>
          ) : null}
          {canChange ? (
            <Button onClick={() => whenSaved(() => setCreating(true))} size="sm" variant="outline">
              <PlusIcon />
              New template
            </Button>
          ) : null}
          <RegroupDialog
            onOpenChange={setRegrouping}
            initialPlanId={url.notBooked || null}
            onRegroup={(planId, name, start) => void regroup(planId, name, start)}
            open={regrouping}
            pending={regroupPending}
            quarters={quarters}
          />
        </>
      }
      // How it works, one click away rather than above the work (console-development).
      info={
        <p>
          Group the benefit-package properties into days by clicking them on the map. Every change is saved as you make
          it, and anyone else with the template open sees it at once.
        </p>
      }
      infoLabel="How the group maker works"
      title="TBP group maker"
    />
  );

  if (properties.isLoading || templates.isLoading)
    return (
      <>
        {header}
        <PageSkeleton />
      </>
    );
  if (properties.error)
    return (
      <>
        {header}
        <ErrorState error={properties.error} retry={() => void properties.refetch()} />
      </>
    );
  if (templates.error)
    return (
      <>
        {header}
        <ErrorState error={templates.error} retry={() => void templates.refetch()} />
      </>
    );

  const newDialog = (
    <NewTemplateDialog
      canCopy={Boolean(editor)}
      copyName={editor?.name ?? null}
      onCreate={(name, from, loaded) => void create(name, from, loaded)}
      onOpenChange={setCreating}
      open={creating}
      pending={mutations.create.isPending || mutations.match.isPending}
    />
  );

  const archivedDialog = (
    <ArchivedTemplatesDialog
      onOpenChange={setShowingArchived}
      onUnarchive={unarchive}
      open={showingArchived}
      pendingId={mutations.unarchive.isPending ? (mutations.unarchive.variables ?? null) : null}
      templates={archived}
    />
  );

  if (!usable.length)
    return (
      <div className="grid gap-4">
        {header}
        <EmptyState
          description={`${(made?.rows.length ?? 0).toLocaleString()} enrolled properties are ready to group. Start blank, or from a groups file the office already made.`}
          icon={ShapesIcon}
          title="No groupings yet"
        >
          {canChange ? (
            <div className="flex flex-wrap justify-center gap-2">
              <Button onClick={() => setCreating(true)}>
                <PlusIcon />
                New template
              </Button>
              {archived.length ? (
                <Button onClick={() => setShowingArchived(true)} variant="outline">
                  <ArchiveRestoreIcon />
                  Archived templates ({archived.length})
                </Button>
              ) : null}
            </div>
          ) : null}
        </EmptyState>
        {newDialog}
        {archivedDialog}
      </div>
    );

  const saying: Record<SyncStatus['kind'], string> = {
    saved: 'All changes saved',
    saving: 'Saving…',
    offline: 'Offline — your changes go out when the connection is back',
    refused: 'A change was not saved; the template was read again',
  };

  return (
    <div className="grid gap-3">
      {header}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {editor ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Label className="sr-only" htmlFor="template-name">
              Template name
            </Label>
            <Input
              className="h-8 w-56"
              disabled={!canChange}
              id="template-name"
              maxLength={80}
              onChange={(event) => rename(event.target.value)}
              value={editor.name}
            />
            {open?.isActive ? (
              <Badge title="The daily planner builds each new quarter from this template" variant="success">
                Active
              </Badge>
            ) : null}
            {canChange ? (
              <span
                className={cn(
                  'text-xs',
                  status.kind === 'offline' || status.kind === 'refused' ? 'text-warning font-medium' : 'text-muted-foreground',
                )}
                role="status"
              >
                {saying[status.kind]}
              </span>
            ) : (
              <Badge title="Changes need the planning:publish permission" variant="warning">
                View only &mdash; your changes are not saved
              </Badge>
            )}
            {/* Live in the accent, as the console marks today and what is selected (console-development). */}
            <span
              className={cn('flex items-center gap-1.5 text-xs', live.connected ? 'text-highlight' : 'text-muted-foreground')}
              title={live.connected ? 'Changes by others appear as they are made' : 'Connecting to live editing'}
            >
              <span aria-hidden className={cn('size-1.5 rounded-full', live.connected ? 'bg-highlight' : 'bg-muted-foreground/50')} />
              {live.connected ? 'Live' : 'Connecting…'}
            </span>
            {others.length ? (
              <span className="flex items-center gap-1.5" title={others.map((entry) => entry.name).join(', ')}>
                <span className="text-muted-foreground text-xs">Also here:</span>
                {others.map((entry) => (
                  <span
                    className="bg-highlight/10 text-highlight flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium"
                    key={entry.userId}
                  >
                    <span aria-hidden>{initialsOf(entry.name)}</span>
                    <span className="max-w-28 truncate">{entry.name}</span>
                  </span>
                ))}
              </span>
            ) : null}
          </div>
        ) : null}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {quarters.length ? (
            <Select onValueChange={(value) => setUrl({ notBooked: value === 'all' ? '' : value })} value={url.notBooked || 'all'}>
              <SelectTrigger aria-label="Properties shown" className="w-60" size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Every enrolled property</SelectItem>
                {quarters.map((quarter) => (
                  <SelectItem key={quarter.id} value={quarter.id}>
                    {quarter.label} &middot; unscheduled visits
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          {/* The map's switches behind one button, as on the plan's schedule (console-development). */}
          <MapDisplayOptions display={display} onChange={setDisplay} variant="outline" />
          {/*
            What is done to the template once, in a menu rather than two more
            buttons in the toolbar (console-development). Archive still asks first.
          */}
          {canChange && editor ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="outline">
                  {mutations.setActive.isPending ? <Spinner /> : <EllipsisIcon />}
                  More
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  disabled={mutations.setActive.isPending}
                  onSelect={() => setActive(!open?.isActive)}
                  title="The daily planner builds each new quarter from the active template. A quarter already built keeps its own grouping."
                >
                  <StarIcon />
                  {open?.isActive ? 'Stop using for new quarters' : 'Use for new quarters'}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => whenSaved(() => setArchiving(true))}>
                  <ArchiveIcon />
                  Archive…
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => setShowingArchived(true)}>
                  <ArchiveRestoreIcon />
                  Archived templates ({archived.length})
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </div>

      {properties.data?.withoutPosition ? (
        <p className="text-muted-foreground text-xs">
          {properties.data.withoutPosition.toLocaleString()} enrolled{' '}
          {properties.data.withoutPosition === 1 ? 'property has' : 'properties have'} no position yet, so
          no group can hold them and a build gives them no day. Set one under Map position on the property&rsquo;s page.
        </p>
      ) : null}

      {url.notBooked && notBooked.data && offered && editor && wholeYear ? (
        <div className="bg-card flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2" role="status">
          <p className="min-w-0 flex-1 text-sm">
            &ldquo;{editor.name}&rdquo; groups every property, so {notBooked.data.quarter}&rsquo;s{' '}
            {offered.rows.size.toLocaleString()} unscheduled properties are all inside its groups and the map shows
            them all. To group only {notBooked.data.quarter}&rsquo;s, start a template of its own &mdash; nothing in
            &ldquo;{editor.name}&rdquo; changes.
          </p>
          {canChange ? (
            <Button onClick={() => whenSaved(() => setRegrouping(true))} size="sm">
              <CalendarSyncIcon />
              Start a {notBooked.data.quarter} template
            </Button>
          ) : null}
        </div>
      ) : url.notBooked && notBooked.data && offered ? (
        <p className="text-muted-foreground text-xs" role="status">
          Showing the {offered.rows.size.toLocaleString()} properties of {notBooked.data.quarter}&rsquo;s unscheduled
          visits ({notBooked.data.visits.toLocaleString()} {notBooked.data.visits === 1 ? 'visit' : 'visits'}, none booked
          on a day) &mdash; what a Rebuild of {notBooked.data.quarter} groups. Properties already in a group stay on the map.
          {offered.unplaceable
            ? ` ${offered.unplaceable.toLocaleString()} more have no position, or left the package, and cannot be placed here.`
            : ''}
        </p>
      ) : url.notBooked && notBooked.isError ? (
        <p className="text-warning text-xs">That quarter&rsquo;s visits could not be read: every property is shown.</p>
      ) : null}

      {/* Not under a quarter's filter: there every property outside the quarter
          would read as new to the package (2026-10-15). */}
      {editor && !offered && shownChanges?.templateId === editor.templateId ? (
        <PackageChangesPanel
          canChange={canChange}
          changes={shownChanges}
          onAdd={addToGroup}
          onRefresh={() => void changes.refetch()}
          onRemove={takeOut}
          refreshing={changes.isFetching}
        />
      ) : null}

      {editor && made ? (
        <ManualGroupingView
          file={made.file}
          fileName={editor.name}
          initial={editor.initial}
          key={editor.key}
          lines={display.lines}
          live={liveView}
          onChange={onViewChange}
          only={offered?.rows ?? null}
          persist={false}
          prints={EMPTY_PRINTS}
          properties={made.rows}
          road={display.road}
          showLegTimes={display.legTimes}
          showOutlines={display.outlines}
          zones={zones}
        />
      ) : (
        <PageSkeleton cards={1} />
      )}

      {newDialog}
      {archivedDialog}

      <AlertDialog onOpenChange={setArchiving} open={archiving}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive {editor?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              It is no longer offered when a quarter is built, and stops being the active template. A quarter already
              built from it keeps its days; rebuilding that quarter asks for another grouping. Anyone else with it
              open is told. You can bring it back from Archived templates, in More.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction disabled={mutations.archive.isPending} onClick={archive}>
              Archive
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** The maker saves to the server, so there is nothing to fingerprint for the browser's autosave. */
const EMPTY_PRINTS: ReadonlyMap<number, string> = new Map();

/** A new template: a name, and what it starts from. */
function NewTemplateDialog({
  open,
  onOpenChange,
  canCopy,
  copyName,
  pending,
  onCreate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canCopy: boolean;
  copyName: string | null;
  pending: boolean;
  onCreate: (name: string, from: StartFrom, loaded: LoadedGroupFile | null) => void;
}) {
  const [name, setName] = useState('');
  const [from, setFrom] = useState<StartFrom>('blank');
  const [loaded, setLoaded] = useState<LoadedGroupFile | null>(null);
  const reset = (next: boolean) => {
    if (!next) {
      setName('');
      setFrom('blank');
      setLoaded(null);
    }
    onOpenChange(next);
  };
  const option = (value: StartFrom, title: string, detail: string, disabled = false) => (
    <label
      className={cn(
        'hover:bg-accent/60 grid cursor-pointer gap-0.5 rounded-lg border px-3 py-2',
        from === value && 'border-ring bg-accent',
        disabled && 'pointer-events-none opacity-50',
      )}
    >
      <span className="flex items-center gap-2">
        <input
          checked={from === value}
          className="accent-primary"
          disabled={disabled}
          name="new-template-start"
          onChange={() => setFrom(value)}
          type="radio"
          value={value}
        />
        <span className="text-sm font-medium">{title}</span>
      </span>
      <span className="text-muted-foreground text-xs">{detail}</span>
    </label>
  );
  const ready = name.trim().length > 0 && (from !== 'file' || loaded !== null);

  return (
    <Dialog onOpenChange={reset} open={open}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New template</DialogTitle>
          <DialogDescription>
            A grouping of every enrolled property into days. It is used only once it is chosen for a quarter&rsquo;s
            build, or made the one new quarters are built from.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          <Label htmlFor="new-template-name">Name</Label>
          <Input
            id="new-template-name"
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
            placeholder="Outside in, Q1 2027"
            value={name}
          />
        </div>
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm font-medium">Start from</legend>
          {option('blank', 'Nothing', 'Every property in no group, to click into groups.')}
          {option(
            'copy',
            copyName ? `A copy of ${copyName}` : 'A copy of the open template',
            'Its groups as they are now, saved or not, to change without touching it.',
            !canCopy,
          )}
          {option('file', 'A groups file', 'A CSV the office made. Each row is matched to its property by address.')}
          {from === 'file' ? (
            <div className="flex items-center gap-2 pl-6">
              <GroupFilePicker label={loaded ? 'Choose another file' : 'Choose a file'} onLoad={setLoaded} />
              {loaded ? (
                <span className="text-muted-foreground min-w-0 truncate text-xs">
                  {loaded.name} &middot; {loaded.file.groups.length.toLocaleString()} groups
                </span>
              ) : null}
            </div>
          ) : null}
        </fieldset>
        <DialogFooter>
          <Button onClick={() => reset(false)} type="button" variant="outline">
            Cancel
          </Button>
          <Button disabled={!ready || pending} onClick={() => onCreate(name.trim(), from, loaded)} type="button">
            {pending ? <Spinner /> : null}
            Create
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** How a template of a quarter's unscheduled visits starts: empty, or grouped by the build's rules. */
type RegroupStart = 'hand' | 'grouped';

/**
 * A quarter's unscheduled visits made into a template: which quarter, and what
 * to call it. Says how many visits there are before anything is made.
 */
function RegroupDialog({
  open,
  onOpenChange,
  quarters,
  initialPlanId = null,
  pending,
  onRegroup,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  quarters: readonly { id: string; label: string }[];
  /** The quarter already being looked at, chosen first. */
  initialPlanId?: string | null;
  pending: boolean;
  onRegroup: (planId: string, name: string, start: RegroupStart) => void;
}) {
  const [chosen, setChosen] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [start, setStart] = useState<RegroupStart>('hand');
  const planId =
    chosen ?? (quarters.some((entry) => entry.id === initialPlanId) ? initialPlanId : null) ?? quarters[0]?.id ?? null;
  const quarter = quarters.find((entry) => entry.id === planId) ?? null;
  const count = usePlanNotBooked(open ? planId : null);
  const visits = count.data?.visits ?? 0;
  const title = name.trim() || (quarter ? `${quarter.label} regroup` : '');
  const reset = (next: boolean) => {
    if (!next) {
      setChosen(null);
      setName('');
      setStart('hand');
    }
    onOpenChange(next);
  };
  const option = (value: RegroupStart, title: string, detail: string) => (
    <label
      className={cn(
        'hover:bg-accent/60 grid cursor-pointer gap-0.5 rounded-lg border px-3 py-2',
        start === value && 'border-ring bg-accent',
      )}
    >
      <span className="flex items-center gap-2">
        <input
          checked={start === value}
          className="accent-primary"
          name="regroup-start"
          onChange={() => setStart(value)}
          type="radio"
          value={value}
        />
        <span className="text-sm font-medium">{title}</span>
      </span>
      <span className="text-muted-foreground text-xs">{detail}</span>
    </label>
  );

  return (
    <Dialog onOpenChange={reset} open={open}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Regroup unscheduled visits</DialogTitle>
          <DialogDescription>
            A new template of only a quarter&rsquo;s visits with no booked day &mdash; the ones unscheduled from its
            plan, and any never placed. Only they are on the map. Your other templates do not change.
          </DialogDescription>
        </DialogHeader>
        {quarters.length > 1 ? (
          <fieldset className="grid gap-2">
            <legend className="mb-2 text-sm font-medium">Quarter</legend>
            <Select onValueChange={setChosen} value={planId ?? undefined}>
              <SelectTrigger aria-label="Quarter to regroup" size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {quarters.map((entry) => (
                  <SelectItem key={entry.id} value={entry.id}>
                    {entry.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </fieldset>
        ) : null}
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm font-medium">Start from</legend>
          {option('hand', 'Nothing grouped — I group them by hand', 'Every one of them on the map, in no group yet.')}
          {option(
            'grouped',
            'Grouped for me into compact days',
            'As a build groups them: 9 a day, a 10th within 5 minutes, never more than 20 minutes between properties. Change them as you like.',
          )}
        </fieldset>
        <div className="grid gap-2">
          <Label htmlFor="regroup-template-name">Template name</Label>
          <Input
            id="regroup-template-name"
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
            placeholder={quarter ? `${quarter.label} regroup` : undefined}
            value={name}
          />
        </div>
        <p className="text-muted-foreground text-sm" role="status">
          {count.isLoading
            ? 'Counting the unscheduled visits…'
            : count.error
              ? count.error.message
              : visits
                ? `${visits.toLocaleString()} unscheduled ${visits === 1 ? 'visit' : 'visits'} in ${quarter?.label ?? 'the quarter'}.`
                : `${quarter?.label ?? 'This quarter'} has no unscheduled visits. Unschedule its pending visits on the Benefit package plan first.`}
        </p>
        <DialogFooter>
          <Button onClick={() => reset(false)} type="button" variant="outline">
            Cancel
          </Button>
          <Button
            disabled={!planId || !visits || !title || pending}
            onClick={() => planId && onRegroup(planId, title, start)}
            type="button"
          >
            {pending ? <Spinner /> : null}
            Make the template
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
