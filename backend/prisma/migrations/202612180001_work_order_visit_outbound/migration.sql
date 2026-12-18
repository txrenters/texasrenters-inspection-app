-- A work order put on a technician's day here is put on that day in Jobber
-- too (the office, 2026-12-18, with one reading "Not booked in Jobber":
-- "just sync to jobber ... everything we do in inspection app it should also
-- go to jobber"). The maintenance app made its Jobber job already; this kind
-- gives that job's visit the day and the technician, or makes the visit.

ALTER TYPE "JobberOutboundKind" ADD VALUE IF NOT EXISTS 'WORK_ORDER_VISIT';
