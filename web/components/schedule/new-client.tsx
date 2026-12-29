'use client';

import {
  CLIENT_TITLES,
  type AddressSuggestion,
  type AdminProperty,
  type AppClientSummary,
  type ClientAddressInput,
  type ClientTitle,
  type CreatedClientProperty,
  isClientProperty,
  worthSuggesting,
} from '@texasrenters/shared';
import { PlusIcon, SearchIcon, XIcon } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useAddClientAddress, useAddClientToAddress, useAddressSuggestions, useClients, useCreateClient, useFindAddress, useOwnAddresses, ownWorthAsking } from '@/lib/clients';
import { useDebouncedValue } from '@/lib/use-debounced-value';

/**
 * "Create client or address" (the office, 2026-12-17, with Jobber's windows:
 * "can we add a feature to add new client and their address the same how as
 * jobber works?"), address first: "it is like finding a address first, then
 * there is address and without client, then we can add client".
 *
 * The window opens on the address. As it is typed, places OpenStreetMap holds
 * are listed under the box to pick from (the office, 2026-12-18: "can you add
 * suggestion in buttom"). "Find" reads one typed on a single line into its
 * street, city, state and ZIP with the free Census geocoder, once a press, and
 * what it found is shown to be checked. A
 * client's details are optional: with none the address is saved by itself,
 * and "+ Add client" gives it one later.
 *
 * What is saved is kept in this app and sent to nobody. The address is a pin
 * on the map as it is saved; the answer says when it could not be found.
 */

export type Address = Required<ClientAddressInput>;
type Step = 'new' | 'select' | { client: AppClientSummary };

export const NO_ADDRESS: Address = { street1: '', street2: '', city: '', state: '', postalCode: '', country: 'United States' };
const COUNTRIES = ['United States', 'Canada', 'Mexico'];
/** Radix's Select has no empty value: this one stands for Jobber's "No title". */
const NO_TITLE = 'none';
const HEADING = 'text-heading mb-1 text-sm font-semibold';
/** One line of the list under the Address box: a place already here, or one OpenStreetMap holds. */
type Offered = { kind: 'here'; property: AdminProperty } | { kind: 'osm'; suggestion: AddressSuggestion };
/** How many of this app's own addresses lead the list. */
const OWN_SHOWN = 5;
const NUMBER_ALONE = 'Suggestions appear once part of the street or a name is typed, for example "1111 Main" or the name of a store.';
/** An address already here, as the form's fields hold one. */
const ownPlace = (property: AdminProperty) => ({
  street1: property.addressLine1 ?? '',
  city: property.city ?? '',
  state: property.state ?? '',
  postalCode: property.postalCode ?? '',
});
/** Its name, where that says more than its street does. */
const ownName = (property: AdminProperty) => {
  const name = property.name?.trim();
  return name && name.toLowerCase() !== (property.addressLine1 ?? '').trim().toLowerCase() ? name : null;
};
/** How long typing rests before the list under the Address box is asked for. */
const SUGGEST_AFTER_MS = 350;
/** A suggestion on one line, as Jobber writes an address. */
const oneLine = (place: Pick<AddressSuggestion, 'street1' | 'city' | 'state' | 'postalCode'>) => `${place.street1}, ${place.city}, ${place.state} ${place.postalCode}`.trim();

/** The place as the Schedule's window holds a property it has chosen. */
const asProperty = (made: CreatedClientProperty): AdminProperty => made.property;

export function said(made: CreatedClientProperty, what: string) {
  if (made.onMap) toast.success(what, { description: 'Kept in this app; nothing was sent to Jobber. The address is on the map.' });
  else
    toast.warning(what, {
      description:
        'Kept in this app; nothing was sent to Jobber. The address could not be found for the map yet: check its spelling. It is looked up again every hour.',
    });
}

/** An address picked from a list of suggestions, before it is anybody's. */
export type PickedAddress = Pick<AddressSuggestion, 'street1' | 'city' | 'state' | 'postalCode'>;
/** It on one line, as the Schedule's search lists it. */
export const pickedAddressLine = (place: PickedAddress) => oneLine(place);

type FlowProps = {
  /** What was typed in the search that found nothing: the address to look for. */
  typed?: string;
  /**
   * An address picked in the Schedule's search, "Assign this address to a
   * client" (the office, 2026-12-18, with Jobber's windows): the window opens
   * on the clients to choose one for it, with "Create new client" under them,
   * and the address is already filled in whichever is taken.
   */
  place?: PickedAddress | null;
  onClose: () => void;
  onCreated: (property: AdminProperty) => void;
};

export function NewClientFlow({ open, onClose, ...rest }: FlowProps & { open: boolean }) {
  return (
    <Dialog onOpenChange={(next) => (next ? undefined : onClose())} open={open}>
      {/* Nothing is read or held while it is closed: the Schedule's window opens far more often than this does. */}
      {open ? <NewClientSteps onClose={onClose} {...rest} /> : null}
    </Dialog>
  );
}

/** Mounted as the window opens, so each opening starts from what it was opened with. */
function NewClientSteps({ typed = '', place = null, onClose: close, onCreated }: FlowProps) {
  const [step, setStep] = useState<Step>(place ? 'select' : 'new');
  // Held here, so the address typed is still there when a client already here is chosen for it.
  const [address, setAddress] = useState<Address>(place ? { ...NO_ADDRESS, ...place } : NO_ADDRESS);
  const done = (made: CreatedClientProperty, what: string) => {
    said(made, what);
    onCreated(asProperty(made));
    close();
  };
  return (
    <>
      {step === 'new' ? (
        <NewClient
          address={address}
          onAddress={setAddress}
          onCancel={close}
          onExisting={() => setStep('select')}
          onProperty={(property) => {
            // Already a place here (2026-12-18: "if we have address in propertyware we will use it"): nothing is made or sent.
            toast.success('That address is already here', { description: 'It is used as it is. Nothing was made.' });
            onCreated(property);
            close();
          }}
          onSaved={(made) => done(made, made.client ? `${made.client.name} is a client here` : 'The address was saved')}
          typed={place ? oneLine(place) : typed}
        />
      ) : step === 'select' ? (
        <SelectClient forAddress={place ? oneLine(place) : null} onChosen={(client) => setStep({ client })} onNew={() => setStep('new')} />
      ) : (
        <NewAddress
          address={address}
          client={step.client}
          onAddress={setAddress}
          onCancel={close}
          onSaved={(made) => done(made, `The address was added to ${made.client?.name ?? step.client.name}`)}
        />
      )}
    </>
  );
}

function SelectClient({
  forAddress,
  onNew,
  onChosen,
}: {
  /** The address being given a client, where the window opened on one picked in the search. */
  forAddress: string | null;
  /** "Create new client": the form, with the address as it stands. */
  onNew: () => void;
  onChosen: (client: AppClientSummary) => void;
}) {
  const [typed, setTyped] = useState('');
  const search = useDebouncedValue(typed.trim(), 300);
  const clients = useClients(search, true);
  const rows = clients.data ?? [];
  return (
    <DialogContent className="gap-3 sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>Select or create a client</DialogTitle>
        <DialogDescription>
          {forAddress ? `For ${forAddress}. ` : ''}The clients made in this app: choose the one this address is for, or create a new one.
        </DialogDescription>
      </DialogHeader>
      <Input aria-label="Select a client" autoFocus onChange={(event) => setTyped(event.target.value)} placeholder="Select a client" value={typed} />
      <ul aria-label="Clients" className="max-h-64 divide-y overflow-y-auto rounded-md border">
        {clients.isLoading ? (
          <li className="text-muted-foreground px-3 py-2 text-sm" role="status">
            Loading clients…
          </li>
        ) : clients.isError ? (
          <li className="text-destructive px-3 py-2 text-sm" role="alert">
            The clients could not be read.
          </li>
        ) : !rows.length ? (
          <li className="text-muted-foreground px-3 py-2 text-sm">{search ? 'No client here matches that.' : 'No client has been made here yet.'}</li>
        ) : (
          rows.map((client) => (
            <li key={client.id}>
              <button className="hover:bg-accent focus-visible:bg-accent w-full px-3 py-2 text-left outline-none" onClick={() => onChosen(client)} type="button">
                <span className="text-heading block text-sm font-semibold">{client.name}</span>
                <span className="text-muted-foreground block text-xs">
                  {client.properties.length === 1 ? client.properties[0]!.address : `${client.properties.length} Properties`}
                </span>
                {client.email || client.phone ? (
                  <span className="text-muted-foreground block text-xs">{[client.email, client.phone].filter(Boolean).join(' · ')}</span>
                ) : null}
              </button>
            </li>
          ))
        )}
      </ul>
      <DialogFooter className="sm:justify-start">
        <Button onClick={onNew} type="button" variant="outline">
          <PlusIcon aria-hidden />
          Create new client
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

/**
 * The Address box. Two ways to fill the fields below it:
 *
 * The list under it, as it is typed. First the addresses this app already
 * holds -- the homes from Propertyware and the ones saved here (the office,
 * 2026-12-18: "if we have address in propertyware we will use it not only
 * openstreet") -- found by any part of them, a house number alone included,
 * from this app's own database. Then places OpenStreetMap holds, asked only
 * for words worth asking about. Both once typing has paused. One is picked
 * with the pointer, or the arrow keys and Enter. Nothing is listed for what
 * the window opened with or for a line a pick just wrote, until it is changed.
 *
 * An address already here is not made a second time: where the window is
 * choosing a place for a job (`onExisting`), picking one takes that place as
 * it is. Elsewhere it fills the fields, as any pick does.
 *
 * "Find": the address typed on one line, read into the fields. One request a
 * press, to this app, which asks the free Census geocoder. Street 2 and the
 * country are left as they are: neither service knows a suite.
 */
export function FindAddress({
  typed,
  onFound,
  onExisting,
  placeholder = 'Type the address: number, street, and city or ZIP',
}: {
  typed: string;
  /** `place` is what a pick from OpenStreetMap's list says is there; nothing for Find, which reads only an address. */
  onFound: (found: Pick<Address, 'street1' | 'city' | 'state' | 'postalCode'>, place?: Pick<AddressSuggestion, 'name' | 'kind'>) => void;
  placeholder?: string;
  /** Taken as it is, in place of making it again. */
  onExisting?: (property: AdminProperty) => void;
}) {
  const find = useFindAddress();
  const [line, setLine] = useState(typed);
  const [said_, setSaid] = useState<{ tone: 'found' | 'none'; words: string } | null>(null);
  /** The line nothing is suggested for. */
  const [quiet, setQuiet] = useState(typed);
  const [at, setAt] = useState(-1);
  const paused = useDebouncedValue(line, SUGGEST_AFTER_MS);
  const asked = line === quiet || paused === quiet ? '' : paused;
  const here = useOwnAddresses(asked);
  const suggested = useAddressSuggestions(asked);
  const offered: Offered[] = asked
    ? [
        ...(here.data?.items ?? []).slice(0, OWN_SHOWN).map((property) => ({ kind: 'here' as const, property })),
        ...(suggested.data?.suggestions ?? []).map((suggestion) => ({ kind: 'osm' as const, suggestion })),
      ]
    : [];
  const fromOsm = offered.some((entry) => entry.kind === 'osm');
  const active = at < offered.length ? at : -1;
  const settled = (query: { isFetched: boolean; isFetching: boolean; isPlaceholderData: boolean }) =>
    query.isFetched && !query.isFetching && !query.isPlaceholderData;
  /**
   * Why no list is under the box, said there (the office, 2026-12-18, with
   * "1111" typed and nothing under it: "where is the auto search?"). Only
   * once this app's own addresses have been looked through and have none: a
   * house number alone is not asked of OpenStreetMap, and words that were
   * asked about may find nothing. Not beside what Find or a pick has just said.
   */
  const hint =
    said_ || line === quiet || !line.trim() || offered.length
      ? null
      : !ownWorthAsking(line)
        ? NUMBER_ALONE
        : !asked || paused !== line || !settled(here)
          ? null
          : !worthSuggesting(line)
            ? `No address here has that. ${NUMBER_ALONE}`
            : settled(suggested)
              ? // The street is one this app holds and the number is on none of it: which numbers are (2026-12-29,
                // of "18521" typed for 18251 and found by nothing).
                suggested.data?.hint || 'No suggestions for that. Keep typing, or press Find for a whole address.'
              : null;
  const look = () => {
    const wanted = line.trim();
    if (wanted.length < 6 || find.isPending) return;
    setSaid(null);
    setQuiet(line);
    find.mutate(wanted, {
      onSuccess: ({ found }) => {
        if (!found) {
          setSaid({ tone: 'none', words: 'No address was found for that. Give the house number, the street, and the city or ZIP, or type it in the fields below.' });
          return;
        }
        onFound({ street1: found.street1, city: found.city, state: found.state, postalCode: found.postalCode });
        setSaid({ tone: 'found', words: `Found: ${found.matched}. Check it is the right one before saving.` });
      },
      onError: (error) => setSaid({ tone: 'none', words: error.message }),
    });
  };
  const filled = (
    { street1, city, state, postalCode }: PickedAddress,
    words: string,
    place?: Pick<AddressSuggestion, 'name' | 'kind'>,
  ) => {
    const written = oneLine({ street1, city, state, postalCode });
    onFound({ street1, city, state, postalCode }, place);
    setLine(written);
    setQuiet(written);
    setAt(-1);
    setSaid({ tone: 'found', words });
  };
  const pick = (entry: Offered) => {
    if (entry.kind === 'osm') {
      const { suggestion } = entry;
      filled(
        suggestion,
        suggestion.postalCode ? 'Filled in below. Check it is the right one before saving.' : 'Filled in below, without a ZIP code: type it, and check the address before saving.',
        { name: suggestion.name, kind: suggestion.kind },
      );
      return;
    }
    // Already a place here: it is used as it is, where the window is choosing one.
    if (onExisting) {
      onExisting(entry.property);
      return;
    }
    filled(ownPlace(entry.property), 'Filled in below from an address already here. Check it before saving.');
  };
  return (
    <div className="space-y-1">
      <div className="relative flex gap-2">
        <Input
          aria-label="Find an address"
          autoComplete="off"
          autoFocus
          onChange={(event) => {
            setLine(event.target.value);
            setAt(-1);
          }}
          onKeyDown={(event) => {
            if (offered.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
              event.preventDefault();
              const step = event.key === 'ArrowDown' ? 1 : -1;
              setAt(active < 0 ? (step > 0 ? 0 : offered.length - 1) : (active + step + offered.length) % offered.length);
              return;
            }
            // Enter takes the suggestion the arrows are on, else looks the address up; it does not save the form around it.
            if (event.key !== 'Enter') return;
            event.preventDefault();
            const chosen = offered[active];
            if (chosen) pick(chosen);
            else look();
          }}
          placeholder={placeholder}
          value={line}
        />
        <Button disabled={find.isPending || line.trim().length < 6} onClick={look} type="button" variant="outline">
          <SearchIcon aria-hidden />
          {find.isPending ? 'Finding…' : 'Find'}
        </Button>
        {offered.length ? (
          <div className="bg-popover text-popover-foreground border-border absolute top-full right-0 left-0 z-50 mt-1 rounded-md border py-1 text-sm shadow-md">
            <ul aria-label="Suggested addresses">
              {offered.map((entry, index) => {
                const own = entry.kind === 'here' ? entry.property : null;
                const name = own ? ownName(own) : entry.kind === 'osm' ? entry.suggestion.name : null;
                const where = own ? oneLine(ownPlace(own)) : entry.kind === 'osm' ? oneLine(entry.suggestion) : '';
                return (
                  <li key={own ? `here|${own.id}` : `osm|${name ?? ''}|${where}`}>
                    <button
                      aria-current={index === active ? 'true' : undefined}
                      className={`hover:bg-accent block w-full px-3 py-1.5 text-left ${index === active ? 'bg-accent' : ''}`}
                      // The box keeps the caret: a press here is a pick, not a move away from it.
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => pick(entry)}
                      type="button"
                    >
                      {name ? <span className="text-heading block font-medium">{name}</span> : null}
                      <span className={name ? 'text-muted-foreground block text-xs' : 'block'}>{where}</span>
                      {own ? (
                        <span className="text-muted-foreground block text-[11px]">
                          {isClientProperty(own) ? 'Already here: saved in this app' : 'Already here: from Propertyware'}
                        </span>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
            {/* A condition of using the data, as the map's own credit is: only where some of the list is OpenStreetMap's. */}
            {fromOsm ? <p className="text-muted-foreground px-3 pt-1 text-[11px]">© OpenStreetMap contributors</p> : null}
          </div>
        ) : null}
      </div>
      {said_ ? (
        <p className={said_.tone === 'found' ? 'text-muted-foreground text-xs' : 'text-destructive text-xs'} role="status">
          {said_.words}
        </p>
      ) : null}
      {hint ? <p className="text-muted-foreground text-xs">{hint}</p> : null}
    </div>
  );
}

export function AddressFields({ value, onChange, legend, name }: { value: Address; onChange: (next: Address) => void; legend: string; name: string }) {
  const set = (field: keyof ClientAddressInput) => (event: { target: { value: string } }) => onChange({ ...value, [field]: event.target.value });
  return (
    <fieldset className="space-y-2">
      {legend ? <legend className={HEADING}>{legend}</legend> : null}
      <Input aria-label={`${name} street 1`} autoComplete="off" onChange={set('street1')} placeholder="Street 1" value={value.street1} />
      <Input aria-label={`${name} street 2`} autoComplete="off" onChange={set('street2')} placeholder="Street 2" value={value.street2} />
      <div className="grid grid-cols-2 gap-2">
        <Input aria-label={`${name} city`} autoComplete="off" onChange={set('city')} placeholder="City" value={value.city} />
        <Input aria-label={`${name} state`} autoComplete="off" onChange={set('state')} placeholder="State" value={value.state} />
        <Input aria-label={`${name} ZIP code`} autoComplete="off" onChange={set('postalCode')} placeholder="ZIP code" value={value.postalCode} />
        <Select onValueChange={(country) => onChange({ ...value, country })} value={value.country}>
          <SelectTrigger aria-label={`${name} country`} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {COUNTRIES.map((country) => (
              <SelectItem key={country} value={country}>
                {country}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </fieldset>
  );
}

/** What is missing from an address the map could place, said before anything is sent. */
export function addressProblem(address: Address, of = ''): string | null {
  if (!address.street1.trim()) return `Enter the ${of}street.`;
  if (!address.city.trim()) return `Enter the ${of}city.`;
  if (!address.state.trim()) return `Enter the ${of}state.`;
  if (!address.postalCode.trim()) return `Enter the ${of}ZIP code.`;
  return null;
}

export function Problem({ children }: { children: ReactNode }) {
  return children ? (
    <p className="text-destructive text-sm" role="alert">
      {children}
    </p>
  ) : null;
}

type Contact = { name: string; phone: string; email: string };

/** A client's details, as "New client" and "+ Add client" both take them. */
function useClientDetails() {
  const [title, setTitle] = useState<ClientTitle | ''>('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [leadSource, setLeadSource] = useState('');
  const [every, setEvery] = useState(false);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [billingSame, setBillingSame] = useState(true);
  const [billing, setBilling] = useState(NO_ADDRESS);
  const filled = contacts.filter((contact) => contact.name.trim() || contact.phone.trim() || contact.email.trim());
  const named = [firstName, lastName, companyName].some((part) => part.trim());
  return {
    state: { title, firstName, lastName, companyName, phone, email, leadSource, every, contacts, billingSame, billing },
    set: { setTitle, setFirstName, setLastName, setCompanyName, setPhone, setEmail, setLeadSource, setEvery, setContacts, setBillingSame, setBilling },
    /** A first name, a last name or a company: what makes it a client. */
    named,
    /** Something of a client's was typed, with or without a name. */
    touched: named || Boolean(phone.trim() || email.trim() || leadSource.trim() || filled.length || !billingSame),
    billingProblem: billingSame ? null : addressProblem(billing, 'billing '),
    body: {
      title: title || null,
      firstName,
      lastName,
      companyName,
      phone,
      email,
      leadSource,
      contacts: filled,
      billingAddress: billingSame ? null : billing,
    },
  };
}

function ClientDetails({ details, autoFocus = false }: { details: ReturnType<typeof useClientDetails>; autoFocus?: boolean }) {
  const { state, set } = details;
  const { contacts } = state;
  return (
    <>
      <div className="space-y-2">
        <div className="grid grid-cols-[6.5rem_1fr_1fr] gap-2">
          <Select onValueChange={(next) => set.setTitle(next === NO_TITLE ? '' : (next as ClientTitle))} value={state.title || NO_TITLE}>
            <SelectTrigger aria-label="Title" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_TITLE}>No title</SelectItem>
              {CLIENT_TITLES.map((option) => (
                <SelectItem key={option} value={option}>
                  {option}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input aria-label="First name" autoComplete="off" autoFocus={autoFocus} onChange={(event) => set.setFirstName(event.target.value)} placeholder="First name" value={state.firstName} />
          <Input aria-label="Last name" autoComplete="off" onChange={(event) => set.setLastName(event.target.value)} placeholder="Last name" value={state.lastName} />
        </div>
        <Input aria-label="Company name" autoComplete="off" onChange={(event) => set.setCompanyName(event.target.value)} placeholder="Company name" value={state.companyName} />
        <Input aria-label="Phone number" autoComplete="off" inputMode="tel" onChange={(event) => set.setPhone(event.target.value)} placeholder="Phone number" value={state.phone} />
        <Input aria-label="Email" autoComplete="off" inputMode="email" onChange={(event) => set.setEmail(event.target.value)} placeholder="Email" value={state.email} />
        <Input aria-label="Lead source" autoComplete="off" onChange={(event) => set.setLeadSource(event.target.value)} placeholder="Lead source" value={state.leadSource} />
      </div>
      {state.every ? (
        <>
          <fieldset className="space-y-2">
            <legend className={HEADING}>Additional contacts</legend>
            {contacts.map((contact, index) => {
              const change = (field: keyof Contact) => (event: { target: { value: string } }) =>
                set.setContacts(contacts.map((other, at) => (at === index ? { ...other, [field]: event.target.value } : other)));
              return (
                <div className="grid grid-cols-[1fr_1fr_1fr_auto] gap-2" key={index}>
                  <Input aria-label={`Contact ${index + 1} name`} autoComplete="off" onChange={change('name')} placeholder="Name" value={contact.name} />
                  <Input aria-label={`Contact ${index + 1} phone`} autoComplete="off" onChange={change('phone')} placeholder="Phone number" value={contact.phone} />
                  <Input aria-label={`Contact ${index + 1} email`} autoComplete="off" onChange={change('email')} placeholder="Email" value={contact.email} />
                  <Button aria-label={`Remove contact ${index + 1}`} onClick={() => set.setContacts(contacts.filter((_, at) => at !== index))} size="icon" type="button" variant="ghost">
                    <XIcon aria-hidden />
                  </Button>
                </div>
              );
            })}
            {contacts.length < 10 ? (
              <Button onClick={() => set.setContacts([...contacts, { name: '', phone: '', email: '' }])} size="sm" type="button" variant="outline">
                <PlusIcon aria-hidden />
                Add contact
              </Button>
            ) : null}
          </fieldset>
          <Label className="flex items-center gap-2 text-sm font-normal">
            <Checkbox checked={state.billingSame} onCheckedChange={(checked) => set.setBillingSame(checked === true)} />
            Billing address is the same as property address
          </Label>
          {state.billingSame ? null : <AddressFields legend="Billing address" name="Billing" onChange={set.setBilling} value={state.billing} />}
        </>
      ) : null}
      <button className="text-primary text-sm font-semibold underline underline-offset-4 outline-none focus-visible:ring-2" onClick={() => set.setEvery(!state.every)} type="button">
        {state.every ? 'Show fewer client details' : 'Show every client detail'}
      </button>
    </>
  );
}

export function Buttons({ onCancel, pending }: { onCancel: () => void; pending: boolean }) {
  return (
    <DialogFooter>
      <Button onClick={onCancel} type="button" variant="outline">
        Cancel
      </Button>
      <Button disabled={pending} type="submit">
        {pending ? 'Saving…' : 'Save'}
      </Button>
    </DialogFooter>
  );
}

function NewClient({
  typed,
  address,
  onAddress,
  onExisting,
  onProperty,
  onCancel,
  onSaved,
}: {
  typed: string;
  address: Address;
  onAddress: (next: Address) => void;
  /** An address already here, picked from the list under the box: the place, with nothing made. */
  onProperty: (property: AdminProperty) => void;
  onExisting: () => void;
  onCancel: () => void;
  onSaved: (made: CreatedClientProperty) => void;
}) {
  const create = useCreateClient();
  // One key a form: Save pressed twice, or again after a dropped reply, makes one address.
  const [requestKey] = useState(() => crypto.randomUUID());
  const details = useClientDetails();
  const [pressed, setPressed] = useState(false);
  const problem =
    addressProblem(address) ??
    (details.touched && !details.named ? 'Enter a first name, a last name or a company name for the client, or clear the client’s details to save the address alone.' : null) ??
    details.billingProblem;

  const save = (event: FormEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setPressed(true);
    if (problem || create.isPending) return;
    create.mutate({ requestKey, ...details.body, address }, { onSuccess: onSaved });
  };

  return (
    <DialogContent className="gap-3 sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>New address or client</DialogTitle>
        <DialogDescription>Kept in this app; nothing is sent to Jobber. The address goes on the map as it is saved.</DialogDescription>
      </DialogHeader>
      <form className="space-y-3" noValidate onSubmit={save}>
        <section className="space-y-2">
          <h3 className={HEADING}>Address</h3>
          <FindAddress onExisting={onProperty} onFound={(found) => onAddress({ ...address, ...found })} typed={typed} />
          <AddressFields legend="" name="Property" onChange={onAddress} value={address} />
        </section>
        <section className="space-y-2">
          <h3 className={HEADING}>
            Client <span className="text-muted-foreground font-normal">(optional: leave empty to save the address alone, and add the client later)</span>
          </h3>
          <ClientDetails details={details} />
          <button className="text-primary block text-sm font-semibold underline underline-offset-4 outline-none focus-visible:ring-2" onClick={onExisting} type="button">
            This address is for a client already here
          </button>
        </section>
        <Problem>{pressed ? problem : null}</Problem>
        <Problem>{create.isError ? create.error.message : null}</Problem>
        <Buttons onCancel={onCancel} pending={create.isPending} />
      </form>
    </DialogContent>
  );
}

function NewAddress({
  client,
  address,
  onAddress,
  onCancel,
  onSaved,
}: {
  client: AppClientSummary;
  address: Address;
  onAddress: (next: Address) => void;
  onCancel: () => void;
  onSaved: (made: CreatedClientProperty) => void;
}) {
  const add = useAddClientAddress();
  const [requestKey] = useState(() => crypto.randomUUID());
  const [pressed, setPressed] = useState(false);
  const problem = addressProblem(address);
  const save = (event: FormEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setPressed(true);
    if (problem || add.isPending) return;
    add.mutate({ clientId: client.id, requestKey, address }, { onSuccess: onSaved });
  };
  return (
    <DialogContent className="gap-3 sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>New address for {client.name}</DialogTitle>
        <DialogDescription>
          {client.properties.length
            ? `It has ${client.properties.length === 1 ? client.properties[0]!.address : `${client.properties.length} addresses`} now. To book at one of those, close this and search for it.`
            : 'It has no address yet.'}
        </DialogDescription>
      </DialogHeader>
      <form className="space-y-3" noValidate onSubmit={save}>
        <FindAddress onFound={(found) => onAddress({ ...address, ...found })} typed="" />
        <AddressFields legend="Property address" name="Property" onChange={onAddress} value={address} />
        <Problem>{pressed ? problem : null}</Problem>
        <Problem>{add.isError ? add.error.message : null}</Problem>
        <Buttons onCancel={onCancel} pending={add.isPending} />
      </form>
    </DialogContent>
  );
}

/**
 * "+ Add client": a client for an address made here that has none yet. The
 * address is shown, not asked for again, and is not changed.
 */
export function AddClientDialog({
  property,
  open,
  onClose,
  onAdded,
}: {
  property: Pick<AdminProperty, 'id' | 'addressLine1' | 'addressLine2' | 'city' | 'state' | 'postalCode'>;
  open: boolean;
  onClose: () => void;
  onAdded: (property: AdminProperty) => void;
}) {
  return (
    <Dialog onOpenChange={(next) => (next ? undefined : onClose())} open={open}>
      {open ? <AddClient onAdded={onAdded} onClose={onClose} property={property} /> : null}
    </Dialog>
  );
}

function AddClient({ property, onClose, onAdded }: Omit<Parameters<typeof AddClientDialog>[0], 'open'>) {
  const add = useAddClientToAddress();
  const [requestKey] = useState(() => crypto.randomUUID());
  const details = useClientDetails();
  const [pressed, setPressed] = useState(false);
  const problem = !details.named ? 'Enter a first name, a last name or a company name.' : details.billingProblem;
  const where = [[property.addressLine1, property.addressLine2].filter(Boolean).join(' '), property.city, [property.state, property.postalCode].filter(Boolean).join(' ')]
    .filter(Boolean)
    .join(', ');
  const save = (event: FormEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setPressed(true);
    if (problem || add.isPending) return;
    add.mutate(
      { propertyId: property.id, requestKey, ...details.body },
      {
        onSuccess: (made) => {
          toast.success(`${made.client?.name ?? 'The client'} is the client of ${property.addressLine1 ?? 'this address'}`, {
            description: 'Kept in this app; nothing was sent to Jobber.',
          });
          onAdded(asProperty(made));
          onClose();
        },
      },
    );
  };
  return (
    <DialogContent className="gap-3 sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>Add client</DialogTitle>
        <DialogDescription>For {where}. Kept in this app; nothing is sent to Jobber.</DialogDescription>
      </DialogHeader>
      <form className="space-y-3" noValidate onSubmit={save}>
        <ClientDetails autoFocus details={details} />
        <Problem>{pressed ? problem : null}</Problem>
        <Problem>{add.isError ? add.error.message : null}</Problem>
        <Buttons onCancel={onClose} pending={add.isPending} />
      </form>
    </DialogContent>
  );
}
