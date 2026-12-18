-- A "make a job" or "make a visit" Jobber never answered (the project review,
-- 2026-12-18). A request that timed out was sent again on the next attempt,
-- up to six times, with nothing asking whether Jobber had made it the first
-- time -- which it may have: no answer is not a refusal. These hold when the
-- request went out, written before it is sent and cleared when Jobber answers
-- either way. One still set on the next attempt has Jobber asked for what it
-- made since then, before it is asked to make another.

ALTER TABLE "JobberOutboundTask"
  ADD COLUMN "jobCreateUnansweredAt" TIMESTAMP(3),
  ADD COLUMN "visitCreateUnansweredAt" TIMESTAMP(3);
