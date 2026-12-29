-- A task is completed with a tick, and no photograph is needed (the office,
-- 2026-12-29: "can we make it like not photo required ... just add task
-- complete ... it is just a task"). Since 2026-12-08 every task was made
-- needing one, and could not be completed without it, on the phone or by the
-- office's tick.
--
-- New tasks are made without the need (the application's change). This takes
-- it off the tasks already made and not yet completed, so those can be
-- completed too. A completed task keeps what it was completed under; the
-- photographs anybody took stay, and one can still be added to any task.

UPDATE "ScheduleItem"
   SET "photoRequired" = false
 WHERE "photoRequired" = true
   AND "completedAt" IS NULL;
