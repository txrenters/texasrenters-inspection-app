import { JobberLinkMethod, JobberLinkStatus, JobberRecordKind, Prisma, ScheduleJobberJobStatus } from '@prisma/client';

import { PORTFOLIO_VISIBLE } from '../../admin/inspection-creation';
import { ApplicationError } from '../../common/errors';
import type { PrismaService } from '../../common/prisma.service';
import { PROPERTYWARE_SOURCE_SYSTEM } from '../propertyware/propertyware.constants';
import {
  addressKeyCandidates,
  clientNameAsAddress,
  formatJobberAddress,
  looseAddressKey,
  normalizeAddressKey,
} from './jobber.address';
import { getJobberConfig } from './jobber.config';
import { JobberError } from './jobber.errors';

/**
 * A Jobber client and property made for a home Jobber does not have (the
 * office, 2026-12-17, with a new-to-market home in the new-job window and
 * "This property is not linked to a property in Jobber yet": "what if we get
 * the address in PW then auto create ... a new client if it is NTM"; "for now
 * auto create both so that they can sync").
 *
 * The home is here already -- the Propertyware sync brought it. What is
 * missing is Jobber's side, which this app only ever learned from a visit, and
 * a new home has none. So when a job or a request is sent for such a home,
 * its client and property are made in Jobber first, linked here, and the job
 * goes on as for any home. Made on Save and not when Propertyware first shows
 * the home (the user's choice): only a home that gets work is put in Jobber.
 *
 * ── NEVER A SECOND ONE ───────────────────────────────────────────────────────
 *
 * Sixty-two addresses are in this office's Jobber twice already. So before
 * anything is made:
 * - Jobber's properties are read for one at this address, and one found is
 *   linked instead -- two found is refused. From this app's copy of them (the
 *   mirror) when it was walked whole in the last two days; else Jobber itself
 *   is asked for its clients by the street's number and name, which is how the
 *   office names them. Production had no copy at all on the day this shipped
 *   (2026-12-17), and every Save was refused for want of one;
 * - a search Jobber cannot answer, or one too wide to read whole, is not
 *   taken for "Jobber has none", and nothing is made;
 * - one row a home (`JobberClientCreation`, unique) is claimed first, and the
 *   client's id is kept the moment Jobber gives it, so a press that died
 *   between the client and the property is finished on the next one with that
 *   same client.
 *
 * ── WHAT IS SENT ─────────────────────────────────────────────────────────────
 *
 * The client is named after the home's street line, as the office names its
 * own Jobber clients (`clientNameAsAddress`); the property is the home's
 * address. No person's name, phone or email is sent.
 *
 * Calls to Jobber for one home, once: where there is no current copy, one
 * read of its schema and one search; then two or three reads of its schema
 * and two mutations. Not a billed provider; never on a read, a poll or a refetch.
 * Off unless JOBBER_CLIENT_CREATE_ENABLED is "true", under every switch a job
 * from the Schedule obeys, and at most `CLIENTS_PER_DAY` a day.
 */

export const CLIENTS_PER_DAY = 20;
/** The copy of Jobber's properties is walked whole daily; past this Jobber itself is asked. */
const COPY_FRESH_MS = 48 * 60 * 60_000;
/** A press still marked as sending after this long died half way: the next press takes it over. */
const SENDING_STALE_MS = 2 * 60_000;

type Ask = <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;

interface TypeRef {
  name: string | null;
  kind: string;
  ofType?: TypeRef | null;
}
const TYPE_REF = 'name kind ofType { name kind ofType { name kind ofType { name kind } } }';
const unwrapped = (type: TypeRef | null | undefined): TypeRef | null =>
  !type ? null : type.kind === 'NON_NULL' || type.kind === 'LIST' ? unwrapped(type.ofType) : type;
const isList = (type: TypeRef | null | undefined): boolean =>
  !type ? false : type.kind === 'LIST' || (type.kind === 'NON_NULL' && isList(type.ofType));
const GRAPHQL_NAME = /^[_A-Za-z][_0-9A-Za-z]*$/;

const unavailable = (why: string) =>
  new JobberError(`This home could not be made in Jobber from here: ${why} Make the job in Jobber.`, 'JOBBER_CLIENT_CREATE_UNAVAILABLE', 422);

interface HomeAddress {
  street1: string;
  city: string | null;
  province: string | null;
  postalCode: string | null;
}

export interface ClientCreateCalls {
  clientMutation: string;
  clientInput(name: string): Record<string, unknown>;
  propertyMutation: string;
  propertyInput(address: HomeAddress): Record<string, unknown>;
  /** Where the new property is in `propertyCreate`'s answer. */
  propertyField: string;
}

/**
 * The two mutations, written from what Jobber's own schema says `clientCreate`
 * and `propertyCreate` take.
 *
 * Asked rather than guessed, as `jobEditMutation` is: Jobber's reference could
 * not be read when this was written, and a client made by a guess that was
 * half right is a client with no property. Refused in words -- nothing sent --
 * when either is missing, takes no company name or address, or answers with no
 * `userErrors`. Introspection only; nothing is changed by asking.
 */
export async function clientCreateCalls(ask: Ask): Promise<ClientCreateCalls> {
  const root = await ask<{
    __type: { fields: { name: string; args: { name: string; type: TypeRef }[]; type: TypeRef }[] } | null;
  }>(`query ClientCreateShape { __type(name: "Mutation") { fields { name args { name type { ${TYPE_REF} } } type { ${TYPE_REF} } } } }`);
  const shapeOf = (name: string) => {
    const field = root.__type?.fields?.find((candidate) => candidate.name === name);
    if (!field) throw unavailable(`Jobber has no ${name}.`);
    const input = field.args.find((arg) => unwrapped(arg.type)?.kind === 'INPUT_OBJECT');
    const id = field.args.find((arg) => unwrapped(arg.type)?.name === 'EncodedId');
    const inputType = unwrapped(input?.type)?.name;
    const payloadType = unwrapped(field.type)?.name;
    if (!input || !inputType || !payloadType) throw unavailable(`Jobber's ${name} takes no set of fields.`);
    if (![input.name, inputType, payloadType, id?.name ?? 'id'].every((part) => GRAPHQL_NAME.test(part)))
      throw unavailable(`Jobber's ${name} is named in a way this app does not send.`);
    return { input: input.name, inputType, payloadType, id: id?.name ?? null };
  };
  const client = shapeOf('clientCreate');
  const property = shapeOf('propertyCreate');
  if (!property.id) throw unavailable("Jobber's propertyCreate does not say whose property it is.");

  const fields = await ask<{
    clientInput: { inputFields: { name: string }[] | null } | null;
    clientPayload: { fields: { name: string }[] | null } | null;
    propertyInput: { inputFields: { name: string; type: TypeRef }[] | null } | null;
    propertyPayload: { fields: { name: string }[] | null } | null;
  }>(
    `query ClientCreateFields {
      clientInput: __type(name: "${client.inputType}") { inputFields { name } }
      clientPayload: __type(name: "${client.payloadType}") { fields { name } }
      propertyInput: __type(name: "${property.inputType}") { inputFields { name type { ${TYPE_REF} } } }
      propertyPayload: __type(name: "${property.payloadType}") { fields { name } }
    }`,
  );
  const has = (list: { name: string }[] | null | undefined, name: string) => Boolean(list?.some((entry) => entry.name === name));
  if (!has(fields.clientInput?.inputFields, 'companyName')) throw unavailable(`Jobber's ${client.inputType} has no companyName.`);
  if (!has(fields.clientPayload?.fields, 'client') || !has(fields.clientPayload?.fields, 'userErrors'))
    throw unavailable(`Jobber's ${client.payloadType} has no client or no userErrors.`);
  if (!has(fields.propertyPayload?.fields, 'userErrors')) throw unavailable(`Jobber's ${property.payloadType} has no userErrors.`);
  const propertyField = ['properties', 'property'].find((name) => has(fields.propertyPayload?.fields, name));
  if (!propertyField) throw unavailable(`Jobber's ${property.payloadType} does not give the property back.`);

  // The address is the input's own, or one of a list of properties inside it.
  let listOf: string | null = null;
  if (!has(fields.propertyInput?.inputFields, 'address')) {
    const list = fields.propertyInput?.inputFields?.find((entry) => isList(entry.type) && unwrapped(entry.type)?.kind === 'INPUT_OBJECT');
    const itemType = unwrapped(list?.type)?.name;
    if (!list || !itemType || !GRAPHQL_NAME.test(itemType) || !GRAPHQL_NAME.test(list.name))
      throw unavailable(`Jobber's ${property.inputType} takes no address.`);
    const item = await ask<{ __type: { inputFields: { name: string }[] | null } | null }>(
      `query PropertyCreateItem { __type(name: "${itemType}") { inputFields { name } } }`,
    );
    if (!has(item.__type?.inputFields, 'address')) throw unavailable(`Jobber's ${itemType} takes no address.`);
    listOf = list.name;
  }
  const isCompany = has(fields.clientInput?.inputFields, 'isCompany');

  return {
    clientMutation: `
  mutation CreateClient($input: ${client.inputType}!) {
    clientCreate(${client.input}: $input) {
      client {
        id
      }
      userErrors {
        message
        path
      }
    }
  }
`,
    clientInput: (name) => ({ companyName: name, ...(isCompany ? { isCompany: true } : {}) }),
    propertyMutation: `
  mutation CreateProperty($clientId: EncodedId!, $input: ${property.inputType}!) {
    propertyCreate(${property.id}: $clientId, ${property.input}: $input) {
      ${propertyField} {
        id
      }
      userErrors {
        message
        path
      }
    }
  }
`,
    propertyInput: (address) => {
      const one = {
        address: {
          street1: address.street1,
          ...(address.city ? { city: address.city } : {}),
          ...(address.province ? { province: address.province } : {}),
          ...(address.postalCode ? { postalCode: address.postalCode } : {}),
        },
      };
      return listOf ? { [listOf]: [one] } : one;
    },
    propertyField,
  };
}

interface CopyRow {
  jobberId: string;
  street1: string | null;
  street2: string | null;
  city: string | null;
  province: string | null;
  postalCode: string | null;
  clientId: string | null;
  clientName: string | null;
  linkStatus: string | null;
  linkedBuildingId: string | null;
  linkedAddressLine1: string | null;
  linkedPostalCode: string | null;
}

interface Home {
  id: string;
  street: string;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  key: string;
}

/**
 * The Jobber properties at this home's address, in the copy of Jobber's own.
 *
 * The same street and five-digit ZIP; or the same but for a street type one
 * side left off; or a client named as this home whose property is the street
 * alone. Not one marked "(Do not use)", one set aside as not a property, one a
 * person linked to a house at another address, or one for a unit of the street.
 */
async function inJobbersCopy(prisma: PrismaService, organizationId: string, home: Home): Promise<CopyRow[]> {
  const postal = home.key.split('|')[1]!;
  const rows = await prisma.$queryRaw<CopyRow[]>`
    SELECT record."jobberId",
           record.payload->'address'->>'street1' AS street1,
           record.payload->'address'->>'street2' AS street2,
           record.payload->'address'->>'city' AS city,
           record.payload->'address'->>'province' AS province,
           record.payload->'address'->>'postalCode' AS "postalCode",
           record.payload->'client'->>'id' AS "clientId",
           record.payload->'client'->>'name' AS "clientName",
           link.status::text AS "linkStatus",
           link."propertywareBuildingId" AS "linkedBuildingId",
           linked."addressLine1" AS "linkedAddressLine1",
           linked."postalCode" AS "linkedPostalCode"
      FROM "JobberRecord" AS record
      LEFT JOIN "JobberPropertyLink" AS link
        ON link."organizationId" = record."organizationId"
       AND link."jobberPropertyId" = record."jobberId"
      LEFT JOIN propertyware_buildings AS linked
        ON linked.id = link."propertywareBuildingId"
     WHERE record."organizationId" = ${organizationId}::uuid
       AND record.kind = ${JobberRecordKind.PROPERTY}::"JobberRecordKind"
       AND record."deletedInJobberAt" IS NULL
       AND left(regexp_replace(coalesce(record.payload->'address'->>'postalCode', ''), '[^0-9]', '', 'g'), 5) = ${postal}
  `;
  return atTheHome(rows, home);
}

/** The rows that are this home, by the rules above `inJobbersCopy`. */
function atTheHome(rows: CopyRow[], home: Home): CopyRow[] {
  const loose = looseAddressKey(home.street, home.postalCode);
  return rows.filter((row) => {
    if (/do not use/i.test(`${row.street1 ?? ''} ${row.street2 ?? ''}`)) return false;
    if (row.linkStatus === JobberLinkStatus.IGNORED) return false;
    if (
      row.linkStatus === JobberLinkStatus.LINKED &&
      row.linkedBuildingId !== home.id &&
      normalizeAddressKey(row.linkedAddressLine1, row.linkedPostalCode) !== home.key
    )
      return false;
    const keys = addressKeyCandidates(row.street1, row.street2, row.postalCode);
    if (keys[0] === home.key) return true;
    const named = clientNameAsAddress(row.street1, row.street2, row.clientName);
    if (named && normalizeAddressKey(named, row.postalCode) === home.key) return true;
    // A unit on line 2 is another door; the street type alone may differ.
    return keys.length === 1 && looseAddressKey(row.street1, row.postalCode) === loose;
  });
}

/** How many clients one search reads. More than this for one house number and street is not read through. */
const SEARCH_PAGE = 50;
const ADDRESS_FIELDS = 'address { street1 street2 city province postalCode }';

/**
 * The search for Jobber's clients by words, written from what Jobber's own
 * schema says `clients` takes and how a client holds its properties. Asked
 * rather than guessed, as the mutations are. Introspection only.
 */
export async function clientSearchQuery(ask: Ask, page = SEARCH_PAGE): Promise<{ query: string; propertiesField: string }> {
  const cannot = (why: string) =>
    new JobberError(
      `This property is not linked to a property in Jobber yet, and Jobber could not be asked whether it has it: ${why} Make the job in Jobber.`,
      'JOBBER_CLIENT_SEARCH_UNAVAILABLE',
      422,
    );
  const shape = await ask<{
    root: { fields: { name: string; args: { name: string }[] }[] | null } | null;
    client: { fields: { name: string; args: { name: string }[]; type: TypeRef }[] | null } | null;
  }>(
    `query ClientSearchShape {
      root: __type(name: "Query") { fields { name args { name } } }
      client: __type(name: "Client") { fields { name args { name } type { ${TYPE_REF} } } }
    }`,
  );
  const clients = shape.root?.fields?.find((field) => field.name === 'clients');
  if (!clients?.args.some((arg) => arg.name === 'searchTerm') || !clients.args.some((arg) => arg.name === 'first'))
    throw cannot('its clients cannot be searched by words.');
  const properties = ['clientProperties', 'properties']
    .map((name) => shape.client?.fields?.find((field) => field.name === name))
    .find(Boolean);
  if (!properties) throw cannot("a client's properties cannot be read.");
  const selection = isList(properties.type)
    ? `${properties.name} { id ${ADDRESS_FIELDS} }`
    : `${properties.name}${properties.args.some((arg) => arg.name === 'first') ? '(first: 25)' : ''} { nodes { id ${ADDRESS_FIELDS} } }`;
  return {
    propertiesField: properties.name,
    query: `
  query FindClients($term: String!) {
    clients(first: ${page}, searchTerm: $term) {
      nodes {
        id
        name
        ${selection}
      }
      pageInfo {
        hasNextPage
      }
    }
  }
`,
  };
}

/**
 * The Jobber properties at this home's address, asked of Jobber itself: its
 * clients found by the house number and the street's name -- the office names
 * a client after the home -- and their properties, held to the same rules as
 * the copy's. A client under a person's name whose property Jobber's search
 * does not find by its address is not seen here; one seen on any visit the
 * sync has read was found before this was ever asked (`linkedJobberProperty`).
 */
async function inJobberNow(prisma: PrismaService, ask: Ask, organizationId: string, home: Home): Promise<CopyRow[]> {
  const search = await clientSearchQuery(ask);
  // "7718 Sagemark" of "7718 Sagemark Ridge Drive"; "100 N Main" of "100 N Main St". Not the type, which is written two ways.
  const words = home.street.split(/\s+/).filter(Boolean);
  const name = words.findIndex((word, index) => index > 0 && word.replace(/\W/g, '').length > 2);
  const term = words.slice(0, name < 0 ? words.length : name + 1).join(' ');
  type Property = { id?: string | null; address?: Partial<Record<'street1' | 'street2' | 'city' | 'province' | 'postalCode', string | null>> | null };
  const found = await ask<{
    clients: { nodes: Array<{ id: string; name?: string | null } & Record<string, unknown>>; pageInfo?: { hasNextPage?: boolean | null } | null };
  }>(search.query, { term });
  if (found.clients.pageInfo?.hasNextPage)
    throw new ApplicationError(
      422,
      'JOBBER_CLIENT_SEARCH_TOO_WIDE',
      'This property is not linked to a property in Jobber yet, and Jobber has too many clients like its address to tell whether it has it. Make the job in Jobber.',
    );
  const rows: CopyRow[] = [];
  for (const client of found.clients.nodes) {
    const held = client[search.propertiesField] as Property[] | { nodes?: Property[] | null } | null | undefined;
    for (const property of Array.isArray(held) ? held : (held?.nodes ?? [])) {
      if (!property.id) continue;
      rows.push({
        jobberId: property.id,
        street1: property.address?.street1 ?? null,
        street2: property.address?.street2 ?? null,
        city: property.address?.city ?? null,
        province: property.address?.province ?? null,
        postalCode: property.address?.postalCode ?? null,
        clientId: client.id,
        clientName: client.name ?? null,
        linkStatus: null,
        linkedBuildingId: null,
        linkedAddressLine1: null,
        linkedPostalCode: null,
      });
    }
  }
  if (!rows.length) return [];
  // What a person or the matcher has already said about any of them.
  const links = await prisma.jobberPropertyLink.findMany({
    where: { organizationId, jobberPropertyId: { in: rows.map((row) => row.jobberId) } },
    select: {
      jobberPropertyId: true,
      status: true,
      propertywareBuildingId: true,
      propertywareBuilding: { select: { addressLine1: true, postalCode: true } },
    },
  });
  const linkOf = new Map(links.map((link) => [link.jobberPropertyId, link] as const));
  return atTheHome(
    rows.map((row) => {
      const link = linkOf.get(row.jobberId);
      return link
        ? {
            ...row,
            linkStatus: link.status,
            linkedBuildingId: link.propertywareBuildingId,
            linkedAddressLine1: link.propertywareBuilding?.addressLine1 ?? null,
            linkedPostalCode: link.propertywareBuilding?.postalCode ?? null,
          }
        : row;
    }),
    home,
  );
}

const twice = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/**
 * The Jobber property for a home Jobber's links name none for: one already in
 * Jobber at the address, linked now, or one made there. Null where this does
 * not apply -- switched off, not an active home from Propertyware, no street
 * number to go on, or made once before and unlinked since by a person -- and
 * the caller says "not linked" as it always has.
 */
export async function jobberPropertyForNewHome(
  prisma: PrismaService,
  jobber: { request<T>(organizationId: string, query: string, variables?: Record<string, unknown>): Promise<T> },
  user: { id: string; organizationId: string },
  buildingId: string,
  now = new Date(),
): Promise<{ jobberPropertyId: string; address: string | null } | null> {
  if (!getJobberConfig().clientCreateEnabled) return null;
  const organizationId = user.organizationId;
  const building = await prisma.propertywareBuilding.findFirst({
    where: { id: buildingId, organizationId, sourceSystem: PROPERTYWARE_SOURCE_SYSTEM, isActive: true, ...PORTFOLIO_VISIBLE },
    select: { id: true, addressLine1: true, city: true, state: true, postalCode: true },
  });
  // Propertyware often holds the whole address in line 1; the street is what comes before the city.
  const street = (building?.addressLine1 ?? '').split(',')[0]!.trim();
  const key = normalizeAddressKey(street, building?.postalCode);
  if (!building || !key || !/^\d/.test(street)) return null;
  const home: Home = { id: building.id, street, city: building.city, state: building.state, postalCode: building.postalCode, key };

  const ask: Ask = (query, variables) => jobber.request(organizationId, query, variables);
  const where = { organizationId, propertywareBuildingId: home.id };
  const earlier = await prisma.jobberClientCreation.findFirst({ where });
  // Made before, and not linked now: a person took the link off. Their answer stands.
  if (earlier?.jobberPropertyId) return null;

  if (!earlier?.jobberClientId) {
    const walked = await prisma.jobberMirrorCursor.findFirst({
      where: { organizationId, kind: JobberRecordKind.PROPERTY },
      select: { walkCompletedAt: true },
    });
    // The copy when it is current; Jobber itself when there is none to trust.
    const walkedAt = walked?.walkCompletedAt ?? null;
    const current = walkedAt !== null && now.getTime() - walkedAt.getTime() <= COPY_FRESH_MS;
    const there = current ? await inJobbersCopy(prisma, organizationId, home) : await inJobberNow(prisma, ask, organizationId, home);
    if (new Set(there.map((row) => row.jobberId)).size > 1)
      throw new ApplicationError(
        422,
        'JOBBER_PROPERTY_AMBIGUOUS',
        'Jobber has more than one property at this address. Make the job in Jobber, or link the right one first.',
      );
    const [found] = there;
    if (found) return linkFound(prisma, user, home, found, now);

    const today = await prisma.jobberClientCreation.count({
      where: { organizationId, jobberClientId: { not: null }, createdAt: { gte: new Date(now.getTime() - 24 * 60 * 60_000) } },
    });
    if (today >= CLIENTS_PER_DAY)
      throw new ApplicationError(
        429,
        'JOBBER_CLIENT_CREATE_LIMIT',
        `${CLIENTS_PER_DAY} homes have been made in Jobber from here in the last day, which is the most allowed. Make this one in Jobber.`,
      );
  }

  const row = await claim(prisma, user, home.id, now);
  const refusal = (errors: { message: string }[] | undefined, what: string) => {
    // Jobber's own sentence about the input: nothing of ours is echoed in it.
    if (errors?.[0]) throw new JobberError(`Jobber did not take the new ${what}: ${errors[0].message.slice(0, 200)}`, 'JOBBER_USER_ERROR', 422);
  };
  try {
    const calls = await clientCreateCalls(ask);
    let clientId = row.jobberClientId;
    if (!clientId) {
      const made = await ask<{ clientCreate: { userErrors?: { message: string }[]; client?: { id: string } | null } }>(calls.clientMutation, {
        input: calls.clientInput(home.street),
      });
      refusal(made.clientCreate.userErrors, 'client');
      clientId = made.clientCreate.client?.id ?? null;
      if (!clientId) throw new JobberError('Jobber created no client.', 'JOBBER_CLIENT_NOT_CREATED', 502);
      // Kept before the property is asked for: a failure below is finished on the next press, for this client.
      await prisma.jobberClientCreation.update({ where: { id: row.id }, data: { jobberClientId: clientId } });
    }

    const made = await ask<{ propertyCreate: { userErrors?: { message: string }[] } & Record<string, unknown> }>(calls.propertyMutation, {
      clientId,
      input: calls.propertyInput({ street1: home.street, city: home.city, province: home.state, postalCode: home.postalCode }),
    });
    refusal(made.propertyCreate.userErrors, 'property');
    const answer = made.propertyCreate[calls.propertyField] as { id?: string } | { id?: string }[] | null | undefined;
    const propertyId = (Array.isArray(answer) ? answer[0]?.id : answer?.id) ?? null;
    if (!propertyId) throw new JobberError('Jobber created no property.', 'JOBBER_PROPERTY_NOT_CREATED', 502);

    const address = formatJobberAddress({ addressLine1: home.street, city: home.city, state: home.state, postalCode: home.postalCode });
    const link = {
      jobberClientId: clientId,
      jobberClientName: home.street,
      jobberAddress: address,
      normalizedAddressKey: home.key,
      status: JobberLinkStatus.LINKED,
      // Chosen by the person who pressed Save for this home; the property was made for it.
      method: JobberLinkMethod.MANUAL,
      propertywareBuildingId: home.id,
      unresolvedReason: null,
      linkedByUserId: user.id,
      linkedAt: now,
    };
    await prisma.$transaction([
      prisma.jobberClientCreation.update({
        where: { id: row.id },
        data: { status: ScheduleJobberJobStatus.SENT, jobberPropertyId: propertyId, lastError: null },
      }),
      prisma.jobberPropertyLink.upsert({
        where: { organizationId_jobberPropertyId: { organizationId, jobberPropertyId: propertyId } },
        create: { organizationId, jobberPropertyId: propertyId, ...link },
        update: link,
      }),
      prisma.auditLog.create({
        data: {
          organizationId,
          actorUserId: user.id,
          action: 'JOBBER_CLIENT_CREATED',
          entityType: 'PropertywareBuilding',
          entityId: home.id,
          metadata: { jobberClientId: clientId, jobberPropertyId: propertyId, client: home.street, address },
        },
      }),
    ]);
    return { jobberPropertyId: propertyId, address };
  } catch (error) {
    const message = error instanceof ApplicationError ? error.message : 'Jobber could not be reached.';
    await prisma.jobberClientCreation
      .update({ where: { id: row.id }, data: { status: ScheduleJobberJobStatus.FAILED, lastError: message.slice(0, 500) } })
      .catch(() => undefined);
    throw error;
  }
}

/** Jobber had the home all along: its property is linked, and nothing is made. */
async function linkFound(prisma: PrismaService, user: { id: string; organizationId: string }, home: Home, found: CopyRow, now: Date) {
  const organizationId = user.organizationId;
  const address = formatJobberAddress({
    addressLine1: found.street1,
    addressLine2: found.street2,
    city: found.city,
    state: found.province,
    postalCode: found.postalCode,
  });
  // A link a person or the matcher already decided is left as it is; one never decided is decided now.
  if (found.linkStatus !== JobberLinkStatus.LINKED) {
    const link = {
      jobberClientId: found.clientId,
      jobberClientName: found.clientName,
      jobberAddress: address,
      normalizedAddressKey: home.key,
      status: JobberLinkStatus.LINKED,
      method: JobberLinkMethod.ADDRESS_EXACT,
      propertywareBuildingId: home.id,
      unresolvedReason: null,
      linkedAt: now,
    };
    await prisma.$transaction([
      prisma.jobberPropertyLink.upsert({
        where: { organizationId_jobberPropertyId: { organizationId, jobberPropertyId: found.jobberId } },
        create: { organizationId, jobberPropertyId: found.jobberId, ...link },
        update: link,
      }),
      prisma.auditLog.create({
        data: {
          organizationId,
          actorUserId: user.id,
          action: 'JOBBER_PROPERTY_LINKED_BY_ADDRESS',
          entityType: 'PropertywareBuilding',
          entityId: home.id,
          metadata: { jobberClientId: found.clientId, jobberPropertyId: found.jobberId, address },
        },
      }),
    ]);
  }
  return { jobberPropertyId: found.jobberId, address };
}

/** This press, and no other, makes the home in Jobber. A row that failed, or died half way, is taken over by one press. */
async function claim(prisma: PrismaService, user: { id: string; organizationId: string }, buildingId: string, now: Date) {
  const where = { organizationId: user.organizationId, propertywareBuildingId: buildingId };
  try {
    return await prisma.jobberClientCreation.create({ data: { ...where, requestedById: user.id } });
  } catch (error) {
    if (!twice(error)) throw error;
  }
  const { count } = await prisma.jobberClientCreation.updateMany({
    where: {
      ...where,
      jobberPropertyId: null,
      OR: [
        { status: ScheduleJobberJobStatus.FAILED },
        { status: ScheduleJobberJobStatus.SENDING, updatedAt: { lt: new Date(now.getTime() - SENDING_STALE_MS) } },
      ],
    },
    data: { status: ScheduleJobberJobStatus.SENDING, requestedById: user.id },
  });
  const row = await prisma.jobberClientCreation.findFirst({ where });
  if (!count || !row)
    throw new ApplicationError(409, 'JOBBER_CLIENT_CREATING', 'This home is being made in Jobber now. Give it a moment and press Save again.');
  return row;
}
