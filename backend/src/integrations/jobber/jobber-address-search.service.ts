import { Inject, Injectable, Logger } from '@nestjs/common';
import { JobberRecordKind, type Prisma } from '@prisma/client';
import type { JobberAddressOption } from '@texasrenters/shared';

import { listJobberAddresses } from '../../admin/app-clients';
import type { AuthenticatedUser } from '../../common/auth';
import { businessDate } from '../../common/business-day';
import { PrismaService } from '../../common/prisma.service';
import { searchTerms } from '../../common/search-terms';
import { clientSearchQuery } from './jobber-client-create';
import { isCutShort, summarize } from './jobber-mirror.kinds';
import { JobberClient } from './jobber.client';

/** How many of Jobber's clients one live search reads: the box lists eight addresses. */
export const LIVE_SEARCH_CLIENTS = 10;
/** The most live searches a day for one organization. Past it the copy alone answers. */
export const LIVE_SEARCHES_PER_DAY = 200;
/** The same words are not asked of Jobber again for this long: what it had was saved the first time. */
export const LIVE_SEARCH_REST_MS = 10 * 60_000;
/** How long the written search is kept before Jobber's schema is read again. */
const QUERY_KEPT_MS = 60 * 60_000;

type Property = { id?: string | null; address?: Record<string, unknown> | null };

/**
 * "Search client or address", for an address Jobber has that this app's copy
 * does not have yet (the office, 2026-12-28: "6850 North Fry Road", added in
 * Jobber that morning, was found by Jobber's search and not by ours). The
 * copy of Jobber's properties is walked once a day, so one made today was not
 * in it until tomorrow.
 *
 * The copy is searched first, as before, and answers alone whenever it finds
 * anything. Only when it finds nothing, and what was typed reads as an
 * address -- a house number, then some of a street -- is Jobber's own client
 * search asked. The properties it gives are saved into the copy, exactly as
 * the daily walk saves them, and the copy is searched again: so the answer is
 * held to the same rules, and choosing one works as for any other.
 *
 * Billed calls: none; Jobber's API is not billed. It is rate-limited, so the
 * asks are bounded: ten clients a search, the same words once in ten minutes,
 * two hundred searches a day for an organization, and the web waits for
 * typing to pause. A search Jobber refuses is the copy's answer, as before.
 */
@Injectable()
export class JobberAddressSearchService {
  private readonly logger = new Logger(JobberAddressSearchService.name);
  private readonly asked = new Map<string, number>();
  private readonly days = new Map<string, { day: string; count: number }>();
  private readonly queries = new Map<string, { at: number; query: string; propertiesField: string }>();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JobberClient) private readonly client: JobberClient,
  ) {}

  async search(user: AuthenticatedUser, search: string | undefined, now = new Date()): Promise<JobberAddressOption[]> {
    const organizationId = user.organizationId;
    const here = await listJobberAddresses(this.prisma, organizationId, search);
    const term = (search ?? '').trim().replace(/\s+/g, ' ').slice(0, 100);
    if (here.length || !readsAsAddress(term)) return here;

    const key = `${organizationId}|${term.toLowerCase()}`;
    const last = this.asked.get(key);
    if (last !== undefined && now.getTime() - last < LIVE_SEARCH_REST_MS) return here;
    const day = businessDate(now);
    const spent = this.days.get(organizationId);
    const count = spent?.day === day ? spent.count : 0;
    if (count >= LIVE_SEARCHES_PER_DAY) return here;
    this.days.set(organizationId, { day, count: count + 1 });
    this.asked.set(key, now.getTime());
    if (this.asked.size > 2000) for (const [each, at] of this.asked) if (now.getTime() - at >= LIVE_SEARCH_REST_MS) this.asked.delete(each);

    try {
      const saved = await this.fromJobber(organizationId, term, now);
      return saved ? listJobberAddresses(this.prisma, organizationId, search) : here;
    } catch (error) {
      // Not connected, refused, slow: the search is the copy's, as it was before this.
      this.logger.warn({ event: 'jobber_address_live_search_failed', organizationId, reason: error instanceof Error ? error.name : 'unknown' });
      return here;
    }
  }

  /** Jobber's clients for the words, and their properties saved into the copy. How many were saved. */
  private async fromJobber(organizationId: string, term: string, now: Date): Promise<number> {
    const ask = <T>(query: string, variables?: Record<string, unknown>) => this.client.request<T>(organizationId, query, variables);
    let written = this.queries.get(organizationId);
    if (!written || now.getTime() - written.at >= QUERY_KEPT_MS) {
      written = { at: now.getTime(), ...(await clientSearchQuery(ask, LIVE_SEARCH_CLIENTS)) };
      this.queries.set(organizationId, written);
    }
    const found = await ask<{ clients: { nodes: Array<{ id: string; name?: string | null } & Record<string, unknown>> } }>(written.query, { term });
    let saved = 0;
    for (const client of found.clients.nodes) {
      const held = client[written.propertiesField] as Property[] | { nodes?: Property[] | null } | null | undefined;
      for (const property of Array.isArray(held) ? held : (held?.nodes ?? [])) {
        if (!property.id || !property.address) continue;
        // The shape the daily walk saves a property in, so everything that reads the copy reads this one too.
        const node = { id: property.id, address: property.address, client: { id: client.id, name: client.name ?? null } };
        const data = {
          ...summarize(JobberRecordKind.PROPERTY, node),
          payload: node as Prisma.InputJsonValue,
          extractFailed: false,
          truncated: isCutShort(node),
          lastSeenAt: now,
          deletedInJobberAt: null,
        };
        await this.prisma.jobberRecord.upsert({
          where: { organizationId_kind_jobberId: { organizationId, kind: JobberRecordKind.PROPERTY, jobberId: property.id } },
          create: { organizationId, kind: JobberRecordKind.PROPERTY, jobberId: property.id, ...data },
          update: data,
        });
        saved += 1;
      }
    }
    return saved;
  }
}

/** A house number, then at least a street word or two letters of one: "6850 n fry", "6850 North", not "6850" or "sample depot". */
export function readsAsAddress(term: string): boolean {
  const words = searchTerms(term);
  if (words.length < 2 || !/^\d+[a-z]?$/i.test(words[0]![0]!)) return false;
  return term.replace(/^\S+\s+/, '').replace(/\s/g, '').length >= 3;
}
