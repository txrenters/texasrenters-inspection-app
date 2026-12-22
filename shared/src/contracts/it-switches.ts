/**
 * IT tools > Switches (the office, 2026-12-22, of Schedule later on a visit
 * only this app has: "can we have toggle button on for switching on ... put it
 * in it tools"). A switch turns on something that is built and not yet the
 * office's everyday way; every one is off until somebody with IT tools turns
 * it on, and each turn is written to the audit log.
 */
export const IT_SWITCHES = [
  {
    key: 'appVisitScheduleLater',
    title: 'Schedule later on visits only this app has',
    description:
      'In Edit visit, ticking Schedule later and saving takes the technician off the visit, so it goes to Unscheduled. Off, the box is drawn and cannot be ticked. A visit Jobber has is not affected: its Schedule later always works.',
  },
] as const;

export type ItSwitchKey = (typeof IT_SWITCHES)[number]['key'];

export type ItSwitches = Record<ItSwitchKey, boolean>;

/** Every switch off: what an organization has until one is turned on. */
export const IT_SWITCHES_OFF: ItSwitches = { appVisitScheduleLater: false };
