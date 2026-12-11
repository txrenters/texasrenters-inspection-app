-- A move-in has two reports (the office, 2026-12-12): Good, the house as the
-- tenant receives it, which is what an owner is sent; and Needs review, what
-- the walkthrough said is not in good order, which the office reads to check
-- the make-ready. One more kind of link, so a token serves the document it was
-- opened for. A Needs review link is only ever the office's own one-hour
-- preview; none is created for sharing.

ALTER TYPE "ReportShareKind" ADD VALUE IF NOT EXISTS 'NEEDS_REVIEW';
