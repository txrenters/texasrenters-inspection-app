import {
  addressKeyCandidates,
  buildBuildingIndex,
  looseAddressKey,
  matchBuildingByAddressOrName,
  normalizePostalCode,
  type NamedAddressCandidate,
} from './jobber.address';

/**
 * Where on the map a Jobber visit is, when its Jobber property was never
 * linked to a property here (2026-12-23).
 *
 * A Jobber property is recorded and matched only for a visit this app imports
 * as an inspection: a filter delivery or a repair at an unmapped address is
 * kept out of the mapping queue on purpose. So Jobber's own work at an address
 * this app holds had no link, and no pin -- Moses Rodriguez's make-ready at
 * 10635 Shadow Wood Drive was "not on the map: no place for it yet" beside a
 * visit made here at the same address, pinned.
 *
 * For the map alone, the visit's own stored address is matched to this
 * organization's active properties by the matcher's own keys and its own
 * rule: exactly one, or none. Nothing is written, no queue entry is made, and
 * no inspection, invoice or photograph is filed by it -- a wrong pin is seen
 * and harms nothing, where a wrong link would.
 */
export interface UnlinkedJobberProperty {
  jobberPropertyId: string;
  street1: string | null | undefined;
  street2: string | null | undefined;
  postalCode: string | null | undefined;
}

/** The five-digit ZIPs to read properties of: one small query, not the portfolio. */
export function postalCodesOf(properties: readonly UnlinkedJobberProperty[]): string[] {
  return [...new Set(properties.map((property) => normalizePostalCode(property.postalCode)).filter(Boolean))];
}

export function placesByAddress(
  properties: readonly UnlinkedJobberProperty[],
  buildings: readonly NamedAddressCandidate[],
): Map<string, string> {
  const places = new Map<string, string>();
  if (!properties.length || !buildings.length) return places;
  const index = buildBuildingIndex(buildings);
  for (const property of properties) {
    if (!property.street1?.trim() || !normalizePostalCode(property.postalCode)) continue;
    const match = matchBuildingByAddressOrName(
      index,
      addressKeyCandidates(property.street1, property.street2 ?? null, property.postalCode ?? null),
      looseAddressKey(property.street1, property.postalCode ?? null),
    );
    if (match.outcome === 'MATCHED') places.set(property.jobberPropertyId, match.buildingId);
  }
  return places;
}
