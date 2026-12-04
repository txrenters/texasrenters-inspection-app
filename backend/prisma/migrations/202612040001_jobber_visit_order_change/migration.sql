-- A card dragged up or down a person's Anytime list on the Schedule
-- (2026-12-04): the visit's place in the order the day is driven in. One more
-- kind of the office's changes to a Jobber visit, kept and sent as the others.

ALTER TYPE "JobberVisitChangeKind" ADD VALUE IF NOT EXISTS 'ORDER';
