'use client';

import { IT_SWITCHES } from '@texasrenters/shared';

import { PageHeader } from '@/components/page-header';
import { ErrorState, PageSkeleton } from '@/components/states';
import { Switch } from '@/components/ui/switch';
import { useItSwitches, useSetItSwitch } from '@/lib/it-switches';

/**
 * IT tools > Switches (the office, 2026-12-22: "can we have toggle button on
 * for switching on ... put it in it tools"). Each turns on something that is
 * built and not yet the office's everyday way. A turn is saved as it is made,
 * for the whole organization, and written to the audit log.
 */
export default function ItSwitchesPage() {
  const switches = useItSwitches();
  const set = useSetItSwitch();
  if (switches.isLoading) return <PageSkeleton />;
  if (switches.isError || !switches.data) return <ErrorState error={switches.error} retry={() => void switches.refetch()} />;
  return (
    <div className="space-y-4">
      <PageHeader description="Turn a feature on or off for everyone in the office. A change is saved as soon as it is made." title="Switches" />
      {set.isError ? (
        <p className="text-destructive text-sm" role="alert">
          {set.error instanceof Error ? set.error.message : 'The switch could not be changed.'}
        </p>
      ) : null}
      <ul className="bg-card divide-y rounded-xl border">
        {IT_SWITCHES.map((item) => {
          const on = switches.data[item.key];
          return (
            <li className="flex items-start gap-4 px-4 py-3" key={item.key}>
              <div className="min-w-0 flex-1">
                <p className="text-heading font-semibold" id={`switch-${item.key}`}>
                  {item.title}
                </p>
                <p className="text-muted-foreground mt-0.5 text-sm">{item.description}</p>
              </div>
              <span className="text-muted-foreground w-6 text-sm">{on ? 'On' : 'Off'}</span>
              <Switch
                aria-labelledby={`switch-${item.key}`}
                checked={on}
                className="mt-0.5"
                disabled={set.isPending}
                onCheckedChange={(next) => set.mutate({ key: item.key, on: next })}
              />
            </li>
          );
        })}
      </ul>
    </div>
  );
}
