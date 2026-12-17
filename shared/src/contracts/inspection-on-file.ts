/**
 * Who to call and how to get in, as this app already holds them, for a job's
 * page in the console (the office, 2026-12-17: "can we auto fetch tenants
 * contact information? gate ... doesnt matter if inspection or workorder put
 * them in inspection, if there is currently instruction ... or note always
 * put them below").
 *
 * The tenant is the one the maintenance app sent with a work order, then the
 * lease's primary contact from the Propertyware tenant report. The access
 * lines are the building's gate code, lockbox code and key information from
 * Propertyware (`visitAccessFields`). All of it is this app's own stored
 * copy: reading it asks Propertyware, Jobber and the maintenance app nothing.
 *
 * The phone has shown a technician the same since 2026-11-04 (`JobFile`); the
 * console showed a tenant or a code only where somebody had typed one into
 * the visit's instructions.
 */

export interface OnFileTenant {
  name: string | null;
  phones: string[];
  email: string | null;
  /** Where it is held: the work order the maintenance app sent, or Propertyware's tenant report. */
  source: 'WORK_ORDER' | 'PROPERTYWARE';
}

export interface InspectionOnFile {
  tenants: OnFileTenant[];
  /** "Gate Code", "Lockbox Code", "Key Information": only those that say something. */
  access: { label: string; value: string }[];
}

/** A number as its last ten digits, so "(713) 555-0100" and "+17135550100" are one. Null for less than seven. */
function phoneKey(phone: string): string | null {
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 7 ? digits.slice(-10) : null;
}

/** How a line of instructions names each access field, however it is typed. */
const ACCESS_WORDS: Record<string, RegExp> = {
  'Gate Code': /gate/,
  'Lockbox Code': /lock\s?box|supra/,
  'Key Information': /key/,
};

const words = (value: string) => value.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * The tenants to show, from the two places one is held.
 *
 * A work order's own come first: they are who reported the problem. The
 * Propertyware contact is merged into one of the same name, and is otherwise
 * added only when it says something new -- a different spelling of the same
 * person with the same number is not a second tenant.
 */
export function onFileTenants(
  workOrder: ReadonlyArray<{ name: string | null; phone: string | null; email: string | null }>,
  contact: { name: string | null; phones: readonly string[]; email: string | null } | null,
): OnFileTenant[] {
  const tenants: OnFileTenant[] = workOrder
    .map((tenant) => ({
      name: tenant.name?.trim() || null,
      phones: tenant.phone?.trim() ? [tenant.phone.trim()] : [],
      email: tenant.email?.trim() || null,
      source: 'WORK_ORDER' as const,
    }))
    .filter((tenant) => tenant.name || tenant.phones.length || tenant.email);
  if (!contact) return tenants;

  const known = new Set(tenants.flatMap((tenant) => tenant.phones.map(phoneKey)));
  const emails = new Set(tenants.flatMap((tenant) => (tenant.email ? [words(tenant.email)] : [])));
  const name = contact.name?.trim() || null;
  const seen = new Set<string | null>();
  const phones = contact.phones
    .map((phone) => phone.trim())
    .filter((phone) => {
      const key = phoneKey(phone);
      if (!phone || known.has(key) || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  const email = contact.email?.trim() && !emails.has(words(contact.email)) ? contact.email.trim() : null;

  const same = name ? tenants.find((tenant) => tenant.name && words(tenant.name) === words(name)) : undefined;
  if (same) {
    same.phones.push(...phones);
    same.email ??= email;
    return tenants;
  }
  if (!tenants.length ? name || phones.length || email : phones.length || email)
    tenants.push({ name, phones, email, source: 'PROPERTYWARE' });
  return tenants;
}

/**
 * What is on file that the visit's instructions do not already say, to show
 * below them: a number or a code somebody typed there is not said twice.
 *
 * A tenant is left out when nothing of theirs is new; one with a new number
 * keeps only the new ones. An access line is left out only when a line of the
 * text names it -- "gate", "lockbox", "key" -- and carries its value whole: a
 * code that merely turns up inside an address or a number is still shown,
 * because a code said twice costs nothing and a code hidden costs a trip.
 */
export function onFileBelowInstructions(onFile: InspectionOnFile, instructions: string | null | undefined): InspectionOnFile {
  const text = instructions ?? '';
  if (!text.trim()) return onFile;
  const digits = text.replace(/\D/g, '');
  const written = words(text);
  const tenants = onFile.tenants.flatMap((tenant) => {
    const phones = tenant.phones.filter((phone) => {
      const key = phoneKey(phone);
      return !key || !digits.includes(key);
    });
    const email = tenant.email && !written.includes(words(tenant.email)) ? tenant.email : null;
    const nameIsNew = Boolean(tenant.name) && !written.includes(words(tenant.name!));
    return phones.length || email || nameIsNew ? [{ ...tenant, phones, email }] : [];
  });
  const lines = text.split(/\r?\n/).map(words);
  const access = onFile.access.filter((field) => {
    const value = words(field.value);
    const whole = new RegExp(`(^|[^a-z0-9])${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`);
    const named = ACCESS_WORDS[field.label] ?? /code|key/;
    return !lines.some((line) => named.test(line) && whole.test(line));
  });
  return { tenants, access };
}
