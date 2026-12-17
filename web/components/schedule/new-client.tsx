'use client';

import {
  CLIENT_TITLES,
  type AdminProperty,
  type AppClientSummary,
  type ClientAddressInput,
  type ClientTitle,
  type CreatedClientProperty,
} from '@texasrenters/shared';
import { PlusIcon, XIcon } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useAddClientAddress, useClients, useCreateClient } from '@/lib/clients';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { cn } from '@/lib/utils';

/**
 * Jobber's "Create client or address" (the office, 2026-12-17, with its three
 * windows: "can we add a feature to add new client and their address the same
 * how as jobber works?"): "Select or create a client", then "New client", or
 * a new address for a client already here.
 *
 * What is saved is kept in this app and sent to nobody. The address is looked
 * up once as it is saved, so it is a pin on the map and the job made at it is
 * drawn there; the answer says when it could not be found.
 */

type Step = { at: 'select' } | { at: 'new' } | { at: 'address'; client: AppClientSummary };

const NO_ADDRESS: Required<ClientAddressInput> = {
  street1: '',
  street2: '',
  city: '',
  state: '',
  postalCode: '',
  country: 'United States',
};
const COUNTRIES = ['United States', 'Canada', 'Mexico'];
/** Radix's Select has no empty value: this one stands for Jobber's "No title". */
const NO_TITLE = 'none';

/** The place as the Schedule's window holds a property it has chosen. */
const asProperty = (made: CreatedClientProperty): AdminProperty => made.property;

function said(made: CreatedClientProperty, what: string) {
  if (made.onMap)
    toast.success(what, {
      description: 'Kept in this app; nothing was sent to Jobber. The address is on the map.',
    });
  else
    toast.warning(what, {
      description:
        'Kept in this app; nothing was sent to Jobber. The address could not be found for the map yet: check its spelling. It is looked up again every hour.',
    });
}

export function NewClientFlow({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (property: AdminProperty) => void;
}) {
  const [step, setStep] = useState<Step>({ at: 'select' });
  const close = () => {
    setStep({ at: 'select' });
    onClose();
  };
  const done = (made: CreatedClientProperty, what: string) => {
    said(made, what);
    onCreated(asProperty(made));
    close();
  };
  return (
    <Dialog onOpenChange={(next) => (next ? undefined : close())} open={open}>
      {/* Nothing is read or held while it is closed: the Schedule's window opens far more often than this does. */}
      {!open ? null : step.at === 'select' ? (
        <SelectClient
          onAddress={(client) => setStep({ at: 'address', client })}
          onNew={() => setStep({ at: 'new' })}
        />
      ) : step.at === 'new' ? (
        <NewClient
          onCancel={close}
          onSaved={(made) => done(made, `${made.client.name} is a client here`)}
        />
      ) : (
        <NewAddress
          client={step.client}
          onCancel={close}
          onSaved={(made) => done(made, `The address was added to ${made.client.name}`)}
        />
      )}
    </Dialog>
  );
}

function SelectClient({
  onNew,
  onAddress,
}: {
  onNew: () => void;
  onAddress: (client: AppClientSummary) => void;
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
          The clients made in this app. Choose one to add another address to it, or create a new
          client. A home from Propertyware is found in the search itself.
        </DialogDescription>
      </DialogHeader>
      <Input
        aria-label="Select a client"
        autoFocus
        onChange={(event) => setTyped(event.target.value)}
        placeholder="Select a client"
        value={typed}
      />
      <ul aria-label="Clients" className="max-h-64 divide-y overflow-y-auto rounded-md border">
        {clients.isLoading ? (
          <li className="text-muted-foreground px-3 py-2 text-sm" role="status">
            Loading clients…
          </li>
        ) : clients.isError ? (
          <li className="text-destructive px-3 py-2 text-sm" role="alert">
            The clients could not be read. You can still create a new one.
          </li>
        ) : !rows.length ? (
          <li className="text-muted-foreground px-3 py-2 text-sm">
            {search ? 'No client here matches that.' : 'No client has been made here yet.'}
          </li>
        ) : (
          rows.map((client) => (
            <li key={client.id}>
              <button
                className="hover:bg-accent focus-visible:bg-accent w-full px-3 py-2 text-left outline-none"
                onClick={() => onAddress(client)}
                type="button"
              >
                <span className="text-heading block text-sm font-semibold">{client.name}</span>
                <span className="text-muted-foreground block text-xs">
                  {client.properties.length === 1
                    ? client.properties[0]!.address
                    : `${client.properties.length} Properties`}
                </span>
                {client.email || client.phone ? (
                  <span className="text-muted-foreground block text-xs">
                    {[client.email, client.phone].filter(Boolean).join(' · ')}
                  </span>
                ) : null}
              </button>
            </li>
          ))
        )}
      </ul>
      <button
        className="text-primary hover:bg-accent focus-visible:bg-accent flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm font-medium outline-none"
        onClick={onNew}
        type="button"
      >
        <PlusIcon aria-hidden className="size-4" />
        Create new client
      </button>
    </DialogContent>
  );
}

function AddressFields({
  value,
  onChange,
  legend,
  name,
}: {
  value: Required<ClientAddressInput>;
  onChange: (next: Required<ClientAddressInput>) => void;
  legend: string;
  name: string;
}) {
  const set = (field: keyof ClientAddressInput) => (event: { target: { value: string } }) =>
    onChange({ ...value, [field]: event.target.value });
  return (
    <fieldset className="space-y-2">
      <legend className="text-heading mb-1 text-sm font-semibold">{legend}</legend>
      <Input
        aria-label={`${name} street 1`}
        autoComplete="off"
        onChange={set('street1')}
        placeholder="Street 1"
        value={value.street1}
      />
      <Input
        aria-label={`${name} street 2`}
        autoComplete="off"
        onChange={set('street2')}
        placeholder="Street 2"
        value={value.street2}
      />
      <div className="grid grid-cols-2 gap-2">
        <Input
          aria-label={`${name} city`}
          autoComplete="off"
          onChange={set('city')}
          placeholder="City"
          value={value.city}
        />
        <Input
          aria-label={`${name} state`}
          autoComplete="off"
          onChange={set('state')}
          placeholder="State"
          value={value.state}
        />
        <Input
          aria-label={`${name} ZIP code`}
          autoComplete="off"
          onChange={set('postalCode')}
          placeholder="ZIP code"
          value={value.postalCode}
        />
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
function addressProblem(address: Required<ClientAddressInput>, of = ''): string | null {
  if (!address.street1.trim()) return `Enter the ${of}street.`;
  if (!address.city.trim()) return `Enter the ${of}city.`;
  if (!address.state.trim()) return `Enter the ${of}state.`;
  if (!address.postalCode.trim()) return `Enter the ${of}ZIP code.`;
  return null;
}

function Problem({ children }: { children: ReactNode }) {
  return children ? (
    <p className="text-destructive text-sm" role="alert">
      {children}
    </p>
  ) : null;
}

type Contact = { name: string; phone: string; email: string };

function NewClient({
  onCancel,
  onSaved,
}: {
  onCancel: () => void;
  onSaved: (made: CreatedClientProperty) => void;
}) {
  const create = useCreateClient();
  // One key a form: Save pressed twice, or again after a dropped reply, makes one client.
  const [requestKey] = useState(() => crypto.randomUUID());
  const [title, setTitle] = useState<ClientTitle | ''>('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [leadSource, setLeadSource] = useState('');
  const [address, setAddress] = useState(NO_ADDRESS);
  const [every, setEvery] = useState(false);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [billingSame, setBillingSame] = useState(true);
  const [billing, setBilling] = useState(NO_ADDRESS);
  const [pressed, setPressed] = useState(false);

  const filled = contacts.filter(
    (contact) => contact.name.trim() || contact.phone.trim() || contact.email.trim(),
  );
  const problem = ![firstName, lastName, companyName].some((part) => part.trim())
    ? 'Enter a first name, a last name or a company name.'
    : (addressProblem(address) ?? (billingSame ? null : addressProblem(billing, 'billing ')));

  const save = (event: FormEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setPressed(true);
    if (problem || create.isPending) return;
    create.mutate(
      {
        requestKey,
        title: title || null,
        firstName,
        lastName,
        companyName,
        phone,
        email,
        leadSource,
        contacts: filled,
        billingAddress: billingSame ? null : billing,
        address,
      },
      { onSuccess: onSaved },
    );
  };

  return (
    <DialogContent className="gap-3 sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>New client</DialogTitle>
        <DialogDescription>
          Kept in this app; nothing is sent to Jobber. The address goes on the map as it is saved.
        </DialogDescription>
      </DialogHeader>
      <form className="space-y-3" noValidate onSubmit={save}>
        <fieldset className="space-y-2">
          {every ? (
            <legend className="text-heading mb-1 text-sm font-semibold">
              Primary contact details
            </legend>
          ) : null}
          <div className="grid grid-cols-[6.5rem_1fr_1fr] gap-2">
            <Select onValueChange={(next) => setTitle(next === NO_TITLE ? '' : (next as ClientTitle))} value={title || NO_TITLE}>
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
            <Input
              aria-label="First name"
              autoComplete="off"
              autoFocus
              onChange={(event) => setFirstName(event.target.value)}
              placeholder="First name"
              value={firstName}
            />
            <Input
              aria-label="Last name"
              autoComplete="off"
              onChange={(event) => setLastName(event.target.value)}
              placeholder="Last name"
              value={lastName}
            />
          </div>
          <Input
            aria-label="Company name"
            autoComplete="off"
            onChange={(event) => setCompanyName(event.target.value)}
            placeholder="Company name"
            value={companyName}
          />
        </fieldset>
        <fieldset className="space-y-2">
          {every ? (
            <legend className="text-heading mb-1 text-sm font-semibold">Communication</legend>
          ) : null}
          <Input
            aria-label="Phone number"
            autoComplete="off"
            inputMode="tel"
            onChange={(event) => setPhone(event.target.value)}
            placeholder="Phone number"
            value={phone}
          />
          <Input
            aria-label="Email"
            autoComplete="off"
            inputMode="email"
            onChange={(event) => setEmail(event.target.value)}
            placeholder="Email"
            value={email}
          />
        </fieldset>
        <fieldset className="space-y-2">
          {every ? (
            <legend className="text-heading mb-1 text-sm font-semibold">Lead information</legend>
          ) : null}
          <Input
            aria-label="Lead source"
            autoComplete="off"
            onChange={(event) => setLeadSource(event.target.value)}
            placeholder="Lead source"
            value={leadSource}
          />
        </fieldset>
        {every ? (
          <fieldset className="space-y-2">
            <legend className="text-heading mb-1 text-sm font-semibold">Additional contacts</legend>
            {contacts.map((contact, index) => {
              const set = (field: keyof Contact) => (event: { target: { value: string } }) =>
                setContacts(
                  contacts.map((other, at) =>
                    at === index ? { ...other, [field]: event.target.value } : other,
                  ),
                );
              return (
                <div className="grid grid-cols-[1fr_1fr_1fr_auto] gap-2" key={index}>
                  <Input
                    aria-label={`Contact ${index + 1} name`}
                    autoComplete="off"
                    onChange={set('name')}
                    placeholder="Name"
                    value={contact.name}
                  />
                  <Input
                    aria-label={`Contact ${index + 1} phone`}
                    autoComplete="off"
                    onChange={set('phone')}
                    placeholder="Phone number"
                    value={contact.phone}
                  />
                  <Input
                    aria-label={`Contact ${index + 1} email`}
                    autoComplete="off"
                    onChange={set('email')}
                    placeholder="Email"
                    value={contact.email}
                  />
                  <Button
                    aria-label={`Remove contact ${index + 1}`}
                    onClick={() => setContacts(contacts.filter((_, at) => at !== index))}
                    size="icon"
                    type="button"
                    variant="ghost"
                  >
                    <XIcon aria-hidden />
                  </Button>
                </div>
              );
            })}
            {contacts.length < 10 ? (
              <Button
                onClick={() => setContacts([...contacts, { name: '', phone: '', email: '' }])}
                size="sm"
                type="button"
                variant="outline"
              >
                <PlusIcon aria-hidden />
                Add contact
              </Button>
            ) : null}
          </fieldset>
        ) : null}
        <AddressFields
          legend={every ? 'Property address' : ''}
          name="Property"
          onChange={setAddress}
          value={address}
        />
        {every ? (
          <>
            <Label className="flex items-center gap-2 text-sm font-normal">
              <Checkbox
                checked={billingSame}
                onCheckedChange={(checked) => setBillingSame(checked === true)}
              />
              Billing address is the same as property address
            </Label>
            {billingSame ? null : (
              <AddressFields
                legend="Billing address"
                name="Billing"
                onChange={setBilling}
                value={billing}
              />
            )}
          </>
        ) : null}
        <button
          className={cn(
            'text-primary text-sm font-semibold underline underline-offset-4 outline-none focus-visible:ring-2',
          )}
          onClick={() => setEvery(!every)}
          type="button"
        >
          {every ? 'Show fewer client details' : 'Show every client detail'}
        </button>
        <Problem>{pressed ? problem : null}</Problem>
        <Problem>{create.isError ? create.error.message : null}</Problem>
        <DialogFooter>
          <Button onClick={onCancel} type="button" variant="outline">
            Cancel
          </Button>
          <Button disabled={create.isPending} type="submit">
            {create.isPending ? 'Saving…' : 'Save'}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

function NewAddress({
  client,
  onCancel,
  onSaved,
}: {
  client: AppClientSummary;
  onCancel: () => void;
  onSaved: (made: CreatedClientProperty) => void;
}) {
  const add = useAddClientAddress();
  const [requestKey] = useState(() => crypto.randomUUID());
  const [address, setAddress] = useState(NO_ADDRESS);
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
        <AddressFields
          legend="Property address"
          name="Property"
          onChange={setAddress}
          value={address}
        />
        <Problem>{pressed ? problem : null}</Problem>
        <Problem>{add.isError ? add.error.message : null}</Problem>
        <DialogFooter>
          <Button onClick={onCancel} type="button" variant="outline">
            Cancel
          </Button>
          <Button disabled={add.isPending} type="submit">
            {add.isPending ? 'Saving…' : 'Save'}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
