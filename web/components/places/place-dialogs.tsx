'use client';

import {
  type AddressSuggestion,
  type AdminProperty,
  detectPlaceKind,
  PLACE_KIND_LABELS,
  PLACE_KINDS,
  type PlaceKind,
  placeKindOf,
} from '@texasrenters/shared';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';

import { type Address, AddressFields, addressProblem, Buttons, FindAddress, NO_ADDRESS, Problem, said } from '@/components/schedule/new-client';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SegmentedControl } from '@/components/ui/segmented';
import { useCreateClient, useEditPlace } from '@/lib/clients';

const KIND_OPTIONS = PLACE_KINDS.map((value) => ({ value, label: PLACE_KIND_LABELS[value] }));

/**
 * "Add address" in Stores, offices & others (the office, 2026-12-30: "add other
 * addresses like our office address, our store address like home depot with
 * auto detect when we create them and auto suggest").
 *
 * The box is the Schedule's own: a store's name or an address, as it is typed,
 * lists what is already here and then what OpenStreetMap holds, free and
 * capped a day. A pick fills in the name, the address and what the place is.
 * The type is told from the pick, else from the name as it is typed, until
 * somebody presses one: from then on it is theirs.
 */
export function AddPlaceDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const create = useCreateClient();
  // One key a form: Save pressed twice, or again after a dropped reply, makes one address.
  const [requestKey] = useState(() => crypto.randomUUID());
  const [address, setAddress] = useState<Address>(NO_ADDRESS);
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<Pick<AddressSuggestion, 'name' | 'kind'> | null>(null);
  const [chosen, setChosen] = useState<PlaceKind | null>(null);
  const [pressed, setPressed] = useState(false);

  // What the list said the place is holds only while the name is still the one it gave.
  const told = picked && (picked.name ?? '') === name ? picked.kind : null;
  const kind = chosen ?? told ?? detectPlaceKind({ name, street1: address.street1, postalCode: address.postalCode });
  const problem = addressProblem(address);

  const save = (event: FormEvent) => {
    event.preventDefault();
    setPressed(true);
    if (problem || create.isPending) return;
    create.mutate(
      { requestKey, placeName: name, placeKind: kind, address },
      {
        onSuccess: (made) => {
          said(made, `${made.property.name} was saved`);
          onClose();
        },
      },
    );
  };

  return (
    <Dialog onOpenChange={(open) => (open ? undefined : onClose())} open>
      <DialogContent className="gap-3 sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Add address</DialogTitle>
          <DialogDescription>
            A store, an office or anywhere else that is not a managed home. Kept in this app; nothing is sent to Jobber or Propertyware.
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-3" noValidate onSubmit={save}>
          <FindAddress
            onExisting={(property) => {
              toast.success('That address is already here', { description: 'Nothing was made.' });
              onClose();
              router.push(`/properties/${property.id}`);
            }}
            onFound={(found, place) => {
              setAddress((current) => ({ ...current, ...found }));
              setPicked(place ?? null);
              // Another pick is another place: its name takes over, and so does what it is.
              if (place) {
                setName(place.name ?? '');
                setChosen(null);
              }
            }}
            placeholder="Type a store’s name or an address"
            typed=""
          />
          <NameAndKind
            detected={chosen === null && Boolean(name.trim() || address.street1.trim())}
            kind={kind}
            name={name}
            namePlaceholder="For example The Home Depot, Katy. Left empty, the street names it."
            onKind={setChosen}
            onName={setName}
          />
          <AddressFields legend="Address" name="Property" onChange={setAddress} value={address} />
          <Problem>{pressed ? problem : null}</Problem>
          <Problem>{create.isError ? create.error.message : null}</Problem>
          <Buttons onCancel={onClose} pending={create.isPending} />
        </form>
      </DialogContent>
    </Dialog>
  );
}

function NameAndKind({
  name,
  namePlaceholder,
  onName,
  kind,
  onKind,
  detected = false,
}: {
  name: string;
  namePlaceholder?: string;
  onName: (next: string) => void;
  kind: PlaceKind;
  onKind: (next: PlaceKind) => void;
  /** The type shown is this app's reading, not somebody's choice. */
  detected?: boolean;
}) {
  return (
    <>
      <div className="space-y-1">
        <Label htmlFor="place-name">Name</Label>
        <Input autoComplete="off" id="place-name" maxLength={160} onChange={(event) => onName(event.target.value)} placeholder={namePlaceholder} value={name} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl aria-label="Type" onChange={onKind} options={KIND_OPTIONS} value={kind} />
        {detected ? <span className="text-muted-foreground text-xs">Detected. Press another to change it.</span> : null}
      </div>
    </>
  );
}

/** "Edit": the name and the type of an address made here. The address, its pin and its client stay as they are. */
export function EditPlaceDialog({ place, onClose }: { place: Pick<AdminProperty, 'id' | 'name' | 'placeKind' | 'addressLine1'>; onClose: () => void }) {
  const edit = useEditPlace();
  const [name, setName] = useState(place.name);
  const [kind, setKind] = useState<PlaceKind>(placeKindOf(place.placeKind));
  const [pressed, setPressed] = useState(false);
  const problem = name.trim() ? null : 'Enter a name.';
  const save = (event: FormEvent) => {
    event.preventDefault();
    setPressed(true);
    if (problem || edit.isPending) return;
    edit.mutate(
      { propertyId: place.id, name, placeKind: kind },
      {
        onSuccess: (made) => {
          toast.success(`${made.property.name} was saved`);
          onClose();
        },
      },
    );
  };
  return (
    <Dialog onOpenChange={(open) => (open ? undefined : onClose())} open>
      <DialogContent className="gap-3 sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit {place.name}</DialogTitle>
          <DialogDescription>Its name and what it is. {place.addressLine1 ? `The address stays ${place.addressLine1}.` : null}</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" noValidate onSubmit={save}>
          <NameAndKind kind={kind} name={name} onKind={setKind} onName={setName} />
          <Problem>{pressed ? problem : null}</Problem>
          <Problem>{edit.isError ? edit.error.message : null}</Problem>
          <Buttons onCancel={onClose} pending={edit.isPending} />
        </form>
      </DialogContent>
    </Dialog>
  );
}
