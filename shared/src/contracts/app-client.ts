import { z } from 'zod';

/**
 * A client and the address work is done at, made in this app (the office,
 * 2026-12-17, with Jobber's "Create client or address", "Select or create a
 * client" and "New client" windows: "can we add a feature to add new client
 * and their address the same how as jobber works?"; and, with a store's
 * receipt: "this is the type of address mostly our user setup").
 *
 * Until now every place a job could be made at came from Propertyware, so a
 * job at a supplier's store or anybody's address that is not a managed home
 * could only be made in Jobber. A client here is this app's own record and is
 * sent to nobody: not to Jobber, and not to Propertyware, which nothing here
 * writes to.
 *
 * Its address is a row of the same table the properties are in, under its own
 * `sourceSystem`, which the Propertyware sync never reads or touches (as a
 * demo property's is). That is what makes the address searchable in the
 * Schedule's window, bookable as a job, and a pin on the map, with nothing
 * else changed.
 */
export const CLIENT_PROPERTY_SOURCE_SYSTEM = 'client';

/** Whether this place is a client's address made here, not a home from Propertyware. */
export const isClientProperty = (property: { sourceSystem?: string | null }) =>
  property.sourceSystem === CLIENT_PROPERTY_SOURCE_SYSTEM;

/** Jobber's titles, in its order. None is "No title". */
export const CLIENT_TITLES = ['Mr.', 'Ms.', 'Mrs.', 'Miss.', 'Dr.'] as const;
export type ClientTitle = (typeof CLIENT_TITLES)[number];

/** How many new addresses one organization may add in a day: each is looked up once for the map. */
export const CLIENT_ADDRESSES_PER_DAY = 100;

const line = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => value.replace(/\s+/g, ' '));

/** The address work is done at. Street, city, state and ZIP are what the map needs to place it. */
export const clientAddressSchema = z.object({
  street1: line(200).pipe(z.string().min(1, 'Enter the street.')),
  street2: line(200).default(''),
  city: line(100).pipe(z.string().min(1, 'Enter the city.')),
  state: line(50).pipe(z.string().min(1, 'Enter the state.')),
  postalCode: line(20).pipe(z.string().min(1, 'Enter the ZIP code.')),
  country: line(60).default('United States'),
});
export type ClientAddressInput = z.input<typeof clientAddressSchema>;

const contactSchema = z
  .object({
    name: line(120).default(''),
    phone: line(40).default(''),
    email: line(200).default(''),
  })
  .refine((contact) => contact.name || contact.phone || contact.email, 'A contact needs a name, a phone or an email.');

const emailOrNone = line(200).refine((value) => !value || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value), 'That email does not look right.');

const clientFields = {
  title: z.enum(CLIENT_TITLES).nullable().default(null),
  firstName: line(80).default(''),
  lastName: line(80).default(''),
  companyName: line(160).default(''),
  phone: line(40).default(''),
  email: emailOrNone.default(''),
  leadSource: line(120).default(''),
  /** "Additional contacts": other people to call for this client. */
  contacts: z.array(contactSchema).max(10).default([]),
  /** Null is "Billing address is the same as property address". */
  billingAddress: clientAddressSchema.nullable().default(null),
};

/** "New client": the client and the first address work is done at, made together. */
export const newClientSchema = z
  .object({
    /** One key a form: Save pressed twice makes one client. */
    requestKey: z.string().uuid(),
    ...clientFields,
    address: clientAddressSchema,
  })
  .refine((client) => client.firstName || client.lastName || client.companyName, {
    message: 'Enter a first name, a last name or a company name.',
    path: ['firstName'],
  });
export type NewClientInput = z.input<typeof newClientSchema>;

/** Another address for a client already here. */
export const newClientAddressSchema = z.object({ requestKey: z.string().uuid(), address: clientAddressSchema });
export type NewClientAddressInput = z.input<typeof newClientAddressSchema>;

/** How a client is named in a list and on its addresses: the company, else the person. */
export function clientDisplayName(client: { firstName?: string | null; lastName?: string | null; companyName?: string | null }): string {
  const person = [client.firstName, client.lastName].map((part) => part?.trim()).filter(Boolean).join(' ');
  return client.companyName?.trim() || person || 'Client';
}

export interface AppClientContact {
  name: string | null;
  phone: string | null;
  email: string | null;
}

/** A row of "Select or create a client". */
export interface AppClientSummary {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  /** Its addresses, the newest first; a list row shows the one, or how many. */
  properties: { id: string; address: string }[];
}

/** A client as its address's page shows it. */
export interface AppClient extends AppClientSummary {
  title: string | null;
  firstName: string | null;
  lastName: string | null;
  companyName: string | null;
  leadSource: string | null;
  contacts: AppClientContact[];
  /** Null where it is the same as the property's address. */
  billingAddress: string | null;
}

/** What making a client, or an address for one, gives back: the place to book the job at. */
export interface CreatedClientProperty {
  client: { id: string; name: string };
  property: {
    id: string;
    externalId: string;
    name: string;
    addressLine1: string | null;
    addressLine2: string | null;
    city: string | null;
    state: string | null;
    postalCode: string | null;
    sourceSystem: string;
    isActive: boolean;
    lastSyncedAt: string;
    portfolio: null;
  };
  /** Whether the address was found and is on the map now. False: it is looked up again every hour. */
  onMap: boolean;
}
