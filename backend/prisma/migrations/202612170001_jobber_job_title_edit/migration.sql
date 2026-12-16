-- A move-in made a move-out here, or back, renames its Jobber job too (the
-- user, 2026-12-17: "Also rename in Jobber"). The visit's title goes with the
-- console's visit edits, as it always has; the job's title is the job's own
-- and needs a push of its own kind, sent and re-armed like the others.

ALTER TYPE "JobberOutboundKind" ADD VALUE IF NOT EXISTS 'JOB_TITLE_EDIT';
