'use client';

import { worthSuggesting } from '@texasrenters/shared';
import type {
  AddClientInput,
  AdminProperty,
  AddressSuggestion,
  AppClient,
  AppClientSummary,
  CreatedClientProperty,
  EditPlaceInput,
  FoundAddress,
  JobberAddressInput,
  JobberAddressOption,
  NewClientAddressInput,
  NewClientInput,
} from '@texasrenters/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api, queryString } from './api';
import { keys } from './queries';

/**
 * Clients made in this app and the addresses work is done at for them (the
 * office, 2026-12-17: "can we add a feature to add new client and their
 * address the same how as jobber works?"). Read from this app's own database;
 * a Save is one request, and the server looks the address up once for the map.
 */
const CLIENTS = '/api/v1/admin/clients';

/** "Select or create a client": read while its window is open, as what was typed settles. */
export const useClients = (search: string, enabled: boolean) =>
  useQuery({
    queryKey: ['admin', 'clients', search],
    queryFn: ({ signal }) =>
      api<AppClientSummary[]>(`${CLIENTS}${queryString({ search })}`, { signal }),
    enabled,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });

/** The client an address is one of; asked only for an address made in this app. */
export const usePropertyClient = (propertyId: string, enabled: boolean) =>
  useQuery({
    queryKey: ['admin', 'properties', propertyId, 'client'],
    queryFn: ({ signal }) =>
      api<AppClient | null>(`/api/v1/admin/properties/${propertyId}/client`, { signal }),
    enabled: enabled && Boolean(propertyId),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

/** A new place is in every property list and search, and on the map. */
function useNewPlace() {
  const client = useQueryClient();
  return () => {
    void client.invalidateQueries({ queryKey: ['admin', 'clients'] });
    void client.invalidateQueries({ queryKey: ['admin', 'properties'] });
    void client.invalidateQueries({ queryKey: ['admin', 'property-options'] });
    void client.invalidateQueries({ queryKey: ['admin', 'jobber-addresses'] });
    // The maps' own list of where the properties are. It is read once and kept half an hour, since a
    // building does not move -- so an address added here was on no map until the page was loaded again
    // (the office, 2026-12-23: "i add new address but it is not visible to map"). One read of this app's
    // own database for each place added; no map provider is asked.
    void client.invalidateQueries({ queryKey: keys.propertyLocations });
  };
}

export const useCreateClient = () => {
  const onSuccess = useNewPlace();
  return useMutation({
    mutationFn: (input: NewClientInput) =>
      api<CreatedClientProperty>(CLIENTS, { method: 'POST', body: JSON.stringify(input) }),
    onSuccess,
  });
};

export const useAddClientAddress = () => {
  const onSuccess = useNewPlace();
  return useMutation({
    mutationFn: ({ clientId, ...input }: NewClientAddressInput & { clientId: string }) =>
      api<CreatedClientProperty>(`${CLIENTS}/${clientId}/properties`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess,
  });
};

/** "+ Add client": a client for an address made here that has none yet. */
export const useAddClientToAddress = () => {
  const onSuccess = useNewPlace();
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ propertyId, ...input }: AddClientInput & { propertyId: string }) =>
      api<CreatedClientProperty>(`/api/v1/admin/properties/${propertyId}/client`, { method: 'POST', body: JSON.stringify(input) }),
    onSuccess: (made) => {
      onSuccess();
      // The address's own page: its name is the client's now, and its client card has somebody in it.
      void client.invalidateQueries({ queryKey: ['admin', 'property', made.property.id] });
    },
  });
};

/** "Edit" on an address made here: its name and what it is. Nothing is looked up. */
export const useEditPlace = () => {
  const onSuccess = useNewPlace();
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ propertyId, ...input }: EditPlaceInput & { propertyId: string }) =>
      api<CreatedClientProperty>(`/api/v1/admin/properties/${propertyId}/place`, { method: 'PATCH', body: JSON.stringify(input) }),
    onSuccess: (made) => {
      onSuccess();
      void client.invalidateQueries({ queryKey: ['admin', 'property', made.property.id] });
    },
  });
};

/** Whether this app's own addresses are looked through for what is typed: three characters, a house number alone included. */
export const ownWorthAsking = (typed: string) => typed.replace(/\s+/g, ' ').trim().length >= 3;

/**
 * The addresses this app already holds that match what is typed in the Address
 * box -- the homes from Propertyware and the ones saved here (the office,
 * 2026-12-18: "if we have address in propertyware we will use it not only
 * openstreet"). The Schedule's own search of places, one small page: this
 * app's database, no outside service. Asked once typing has paused, and not
 * again for the same words for a minute.
 */
export const useOwnAddresses = (typed: string) => {
  const search = typed.replace(/\s+/g, ' ').trim();
  return useQuery({
    queryKey: ['own-addresses', search.toLowerCase()],
    queryFn: ({ signal }) =>
      api<{ items?: AdminProperty[] }>(`/api/v1/admin/properties${queryString({ page: 1, pageSize: 5, active: true, search })}`, { signal }),
    enabled: ownWorthAsking(search),
    placeholderData: (previous) => previous,
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
};

/**
 * The list under the Address box. Asked once typing has paused (the caller
 * passes what was typed after the pause) and only for words worth asking
 * about; the same words are not asked again for five minutes. The server asks
 * OpenStreetMap, free and capped a day, and answers empty when it cannot.
 */
export const useAddressSuggestions = (typed: string) => {
  const address = typed.replace(/\s+/g, ' ').trim();
  return useQuery({
    queryKey: ['address-suggestions', address.toLowerCase()],
    // `hint`: said by the server where the street is in this app's own street list and the house number typed is on none of it (2026-12-29).
    queryFn: () => api<{ suggestions: AddressSuggestion[]; hint?: string | null }>(`/api/v1/admin/addresses/suggest${queryString({ address })}`),
    enabled: worthSuggesting(address),
    // The list stays while the next words are asked about, rather than blinking away.
    placeholderData: (previous) => previous,
    staleTime: 5 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
};

/**
 * "Find": one request a press. The server asks the free
 * Census geocoder and writes nothing; `found` is null where nothing matched.
 */
export const useFindAddress = () =>
  useMutation({
    mutationFn: (address: string) => api<{ found: FoundAddress | null }>(`/api/v1/admin/addresses/find${queryString({ address })}`),
  });

/**
 * Addresses saved in Jobber that are not a place here yet, for the Schedule's
 * search: this app's stored copy, so Jobber is asked nothing. Not read for
 * less than three characters, which the server would answer with none.
 */
export const useJobberAddresses = (search: string, enabled: boolean) =>
  useQuery({
    queryKey: ['admin', 'jobber-addresses', search],
    queryFn: ({ signal }) => api<JobberAddressOption[]>(`/api/v1/admin/jobber-addresses${queryString({ search })}`, { signal }),
    enabled: enabled && search.trim().length >= 3,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });

/** One of those, chosen: made a place here, with its Jobber client's name as its client. */
export const useCreateFromJobberAddress = () => {
  const onSuccess = useNewPlace();
  return useMutation({
    mutationFn: (input: JobberAddressInput) =>
      api<CreatedClientProperty>(`${CLIENTS}/from-jobber`, { method: 'POST', body: JSON.stringify(input) }),
    onSuccess,
  });
};
