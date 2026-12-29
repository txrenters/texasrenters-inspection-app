import { Inject, Injectable } from '@nestjs/common';
import { InspectionStatus, JobberRecordKind } from '@prisma/client';
import { OFFICE_JOB_NOTES_MOST, type OfficeJobNote, type OfficeJobNotes } from '@texasrenters/shared';

import type { AuthenticatedUser } from '../common/auth';
import { ApplicationError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';

/**
 * The office's notes on a visit's job, for the technician on it (the office,
 * 2026-12-29: "when office input a note do you think the apps will be able to
 * see it in app? ... make it show to techniciamn").
 *
 * - **Theirs only.** Read for a visit the technician is on now, in their own
 *   organization; any other is "not found", the same answer as one that does
 *   not exist. The job is the visit's own -- never one named by the phone.
 * - **Every note, read-only.** The notes kept on the job's page in this app,
 *   and this app's copy of the job's notes in Jobber. Nothing is written.
 * - **Words only.** A note's files stay with the office: they are counted.
 * - **This app's own rows.** Two reads of the database a request. Jobber is
 *   not asked: its notes come from the copy the sync already keeps, so one
 *   written in Jobber shows once that copy has it. No billed provider is
 *   called.
 */
@Injectable()
export class OfficeJobNotesService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async mine(user: AuthenticatedUser, inspectionId: string): Promise<OfficeJobNotes> {
    const organizationId = user.organizationId;
    const visit = await this.prisma.inspection.findFirst({
      where: {
        id: inspectionId,
        organizationId,
        status: { not: InspectionStatus.CANCELLED },
        assignments: { some: { technicianId: user.id, isCurrent: true } },
      },
      // A visit booked beside another by one Jobber visit is in that one's job.
      select: { jobberJobId: true, jobberCompanionOf: { select: { jobberJobId: true } } },
    });
    if (!visit) throw new ApplicationError(404, 'ASSIGNED_INSPECTION_NOT_FOUND', 'Assigned inspection was not found.');
    const jobberJobId = visit.jobberJobId ?? visit.jobberCompanionOf?.jobberJobId ?? null;
    if (!jobberJobId) return { notes: [] };

    const [own, record] = await Promise.all([
      this.prisma.jobPageNote.findMany({
        where: { organizationId, jobberJobId },
        orderBy: { createdAt: 'desc' },
        take: OFFICE_JOB_NOTES_MOST,
        select: { id: true, text: true, authorId: true, createdAt: true, _count: { select: { files: true } } },
      }),
      this.prisma.jobberRecord.findFirst({
        where: { organizationId, kind: JobberRecordKind.JOB, jobberId: jobberJobId, deletedInJobberAt: null },
        select: { payload: true },
      }),
    ]);

    const authorIds = [...new Set(own.flatMap((note) => (note.authorId ? [note.authorId] : [])))];
    const people = authorIds.length
      ? await this.prisma.userProfile.findMany({
          where: { id: { in: authorIds }, memberships: { some: { organizationId } } },
          select: { id: true, displayName: true },
        })
      : [];
    const names = new Map(people.map((person) => [person.id, person.displayName?.trim() || null]));

    const notes: OfficeJobNote[] = [
      ...own.map((note): OfficeJobNote => ({
        id: note.id,
        source: 'APP',
        text: note.text,
        author: note.authorId ? (names.get(note.authorId) ?? null) : null,
        createdAt: note.createdAt.toISOString(),
        files: note._count.files,
      })),
      ...jobberNotes(record?.payload),
    ];
    return { notes: newestFirst(notes).slice(0, OFFICE_JOB_NOTES_MOST) };
  }
}

/** Newest first; a note with no time after those that have one, in the order given. */
function newestFirst(notes: OfficeJobNote[]): OfficeJobNote[] {
  const at = (note: OfficeJobNote) => (note.createdAt ? Date.parse(note.createdAt) : Number.NEGATIVE_INFINITY);
  return notes
    .map((note, index) => ({ note, index }))
    .sort((left, right) => at(right.note) - at(left.note) || left.index - right.index)
    .map(({ note }) => note);
}

/**
 * The job's notes as the mirror copied them from Jobber:
 * `notes { nodes { id message createdAt } }`. Whatever else the copy holds, or
 * a shape it does not have, is nothing -- never an error on the phone.
 */
export function jobberNotes(payload: unknown): OfficeJobNote[] {
  const nodes = (payload as { notes?: { nodes?: unknown } } | null | undefined)?.notes?.nodes;
  if (!Array.isArray(nodes)) return [];
  return nodes.flatMap((node, index): OfficeJobNote[] => {
    const { id, message, createdAt } = (node ?? {}) as { id?: unknown; message?: unknown; createdAt?: unknown };
    const text = typeof message === 'string' ? message.trim() : '';
    if (!text) return [];
    const when = typeof createdAt === 'string' && Number.isFinite(Date.parse(createdAt)) ? new Date(createdAt).toISOString() : null;
    return [{ id: `jobber:${typeof id === 'string' && id ? id : index}`, source: 'JOBBER', text, author: null, createdAt: when, files: 0 }];
  });
}
