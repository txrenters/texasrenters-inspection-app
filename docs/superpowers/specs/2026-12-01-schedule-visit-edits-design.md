# Schedule visit edits — design

Date: 2026-12-01
Status: draft, awaiting office review
Release: 1 of 5 (team picker, Completed, Edit visit)

## Why

The office works a day's visits in Jobber's calendar: who is on a visit, when
it is, what it says, whether it is done. The app's Schedule already shows the
same visits in the same layout, but every button answers "Not in this app yet.
Do it in Jobber for now." The office wants to do that work in the app.

What the office said (2026-12-01):

- "we have to copy jobber for internal team use", with screenshots of Jobber's
  team picker, Edit visit, Visit details (Info, Client, Notes, Checklists) and
  More Actions.
- Changes go to the app **and** Jobber: "it should sync always".
- Not yet: "during test it will not go to jobber, for every change now".
- At go-live nothing from the test is sent: "we will start fresh start when
  this feature is live, fresh start sync to jobber".

## The five releases

| # | Release | In this spec |
|---|---|---|
| 1 | Team picker, Completed, Edit visit (title, instructions, day, times, team), Delete | yes |
| 2 | Visit details laid out as Jobber's: Client tab (contacts, property), Notes (leave a note, files and photos, who wrote it) | no |
| 3 | Checklists: fill the Maintenance form, Email, Download | no |
| 4 | Line items; Schedule later; "Email team when assigned"; team reminder | no |
| 5 | More Actions: Text Reminder, Email Reminder, Update Future Visits | no |

Releases 2 to 5 each get their own spec. Each starts by checking what Jobber's
API allows; none of that is proven yet.

## Release 1: what the office can do

On any visit on the Schedule, an inspection or other Jobber work:

- **Team.** The + opens a list of people with a search box, a tick beside
  those on the visit, Select All and Clear. The × beside a name removes that
  person. A visit can hold several people.
- **Completed** (popup) and **Mark Complete** (Visit details): the visit is
  done. Unticking is offered only if Jobber's API can reopen a visit (see
  *Unverified*); otherwise it says to reopen it in Jobber.
- **Edit visit.** A window laid out as Jobber's: Title, Instructions, Start
  date, End date, Start time, End time, Anytime, Assign team members, then
  Cancel and Save. Checklists, Line items, Schedule later, "Email team when
  assigned" and Team reminder are drawn in their places, disabled, marked
  "Coming next": they are releases 3 and 4.
- **Delete** (Edit visit, and More Actions): removes the visit, after a
  confirmation that names it. Offered only for work that is not an inspection
  here. An inspection is cancelled from its own page, as today; that path
  already tells Jobber.
- **More Actions** gains Edit and Delete above the links it has.

Find a time stays as it is ("Not in this app yet"); it is not in the five
releases the office listed.

## The switch

One setting, `JOBBER_SCHEDULE_EDITS`, read by the backend:

| Value | Buttons | Saved | Sent to Jobber |
|---|---|---|---|
| unset / `off` | as today: "Not in this app yet" | nothing | nothing |
| `test` | work | in the app, as a test change | **never** |
| `live` | work | in the app | only changes made after go-live, each as it is made. Nothing made during the test is ever sent |

Anything other than exactly `test` or `live` is `off`, so a typo cannot start
writing to Jobber. Setting it on a server is the office's decision; nothing in
this work sets it.

`live` also needs the two switches every other write to Jobber already obeys
(`JOBBER_SYNC_ENABLED`, `JOBBER_PUSH_EDITS_ENABLED`). With either off, a save
is refused with the reason, not queued.

### A first live test: `JOBBER_SCHEDULE_EDITS_LIVE_ONLY`

Added 2026-12-02, for the office's first test against Jobber ("only ronil
cajan"). A comma-separated list of Jobber user ids or emails. It only narrows
`live`; it sends nothing by itself, and it changes nothing in `test`.

While it names anybody and the switch is `live`:

- a change is queued only for a visit whose whole team is on the list -- theirs
  alone. A visit shared with anybody else, and a visit that is somebody else's,
  is refused (`JOBBER_SCHEDULE_EDITS_GUARDED`) and is changed in Jobber as before;
- a team change may also be made on a visit nobody is on, and the new team may
  hold only people on the list, or nobody;
- the worker checks again on the line that sends, against the visit as the sync
  last read it, and gives up on a change the guard no longer allows;
- a name that matches nobody means nothing is sent for anybody.

Empty or unset: `live` is for everyone, as designed above. It does not cover
booking a new job in Jobber from the New job window (`JOBBER_BOOKING_ENABLED`),
which is a separate path.

## Data model

One new table, scoped by `organizationId`, cascade on organization delete.

### `JobberVisitChange`

One row per change the office made to a visit.

| Column | Notes |
|---|---|
| `id`, `organizationId` | |
| `jobberVisitId` | the visit, by Jobber's id. Not an inspection id: most work orders have no inspection |
| `kind` | enum: `TEAM`, `SCHEDULE`, `DETAILS`, `COMPLETE`, `DELETE` |
| `value` | `Json`, validated by a schema per kind: the whole new value (the full team, the full schedule), never a difference |
| `mode` | enum: `TEST`, `LIVE`. Written from the switch when the row is made; never changed |
| `status` | enum: `PENDING`, `SENT`, `FAILED`, `ABANDONED`. A `TEST` row stays `PENDING` for good: nothing ever sends it |
| `attempts`, `nextAttemptAt`, `lastError`, `sentAt` | as `JobberOutboundTask` |
| `requestedById` | who made it |
| `createdAt`, `updatedAt` | |

Constraints:

- `@@unique([organizationId, jobberVisitId, kind, mode])`. A second edit of the
  same kind replaces the first and re-arms it; the latest value is the one sent.
- A check constraint: `mode = 'TEST'` implies `sentAt IS NULL` and
  `attempts = 0`. A test change cannot be recorded as sent.
- `@@index([organizationId, mode, status, nextAttemptAt])`.

A separate table, not new kinds on `JobberOutboundTask`: that queue is keyed by
inspection and its worker reads the inspection for what to send. These changes
are keyed by visit and carry their own value. Nothing about the existing queue
or its kinds changes.

### Who can be put on a visit

No table. The list is read from the visits the sync already stored: everyone
Jobber has had on a visit the sync read in the last 90 days, by Jobber's user
id, name and email. It is the same source the outbound worker already takes a
person's Jobber id from, it costs no call to Jobber, and it leaves the sync
untouched. Somebody on no visit in that time is not listed until they are on
one.

## How a change travels

### Test

1. The office saves. The backend validates, checks permission and ownership,
   and upserts a `TEST` row with an audit event, in one transaction.
2. The day's read lays `TEST` rows over what Jobber says, for display on the
   Schedule only. A visit with one carries a "Test change" tag and the popup
   says what Jobber still has.
3. Nothing else changes. No inspection is touched, so no technician's phone,
   email or route changes, and no row reaches the worker.

### Live

1. The office saves. The same checks; a `LIVE` row, `PENDING`, with its audit
   event, in one transaction.
2. The outbound worker, on its existing tick, sends each `PENDING` `LIVE` row
   with a call the app already has:

   | Kind | Jobber call |
   |---|---|
   | `TEAM` | `visitEditAssignedUsers` with the whole list of Jobber user ids |
   | `SCHEDULE` | `visitEditSchedule` (start and end: date, time or none, timezone) |
   | `DETAILS` | `visitEdit` (title, instructions) |
   | `COMPLETE` | `visitComplete` |
   | `DELETE` | `visitDelete` |

3. On success the row is `SENT` and that one visit is read again through the
   sync (`syncVisit`). The sync applies it under its usual rules, exactly as if
   the office had made the change in Jobber: this is how an inspection's day or
   technician follows, and how a technician's phone hears of it. No second
   path writes to an inspection.
4. On failure the row backs off and retries, as the existing queue does; after
   the same number of attempts it is `ABANDONED` with a sanitized reason.
5. Until it is sent the Schedule lays the row over Jobber's copy and the popup
   says "Sending to Jobber". Failed or abandoned, it shows the reason and Retry.
   "Use Jobber's" withdraws the change and shows Jobber's copy again.

The worker's query is `mode = LIVE AND status IN (PENDING, FAILED)`. A `TEST`
row is never selected, whatever the switch says later.

### Go-live: the fresh start

When the switch is `live`, `TEST` rows are not read by the day and not seen by
the worker: the Schedule shows what Jobber has. They are kept for the audit
trail and can be removed by a one-off cleanup; nothing depends on that.
Going back from `live` to `test` shows them again, which is the reason to run
the cleanup at go-live. The cleanup is a script the office asks for, not
something a deploy does.

### Two changes of one visit at once

- Two people editing the same kind: the later save replaces the earlier; both
  are in the audit trail.
- The office changes the visit in Jobber while ours is waiting: ours is sent
  and wins, as a console edit does today. After it is sent, Jobber's copy is
  the only copy.
- A visit Jobber deleted: the send fails with Jobber's "not found", the row is
  `ABANDONED` with that reason, and the next sync drops the visit from the day.

## Backend

- `JobberVisitChangeService` (new, `integrations/jobber/`): `request(user,
  jobberVisitId, kind, value)`, `withdraw`, `retry`, and `overlay(visits)` used
  by the day's read. The only writer of `JobberVisitChange` besides the worker.
- Routes on `jobber.controller.ts`, under `day/visits/:jobberVisitId/`:
  `PUT team`, `PUT schedule`, `PUT details`, `POST complete`, `DELETE`,
  `POST changes/:kind/retry`, `DELETE changes/:kind`. `GET day/people` lists
  who can be put on a visit; `GET editable` is one visit with the changes laid
  over, for the popup and Edit visit.
- Request bodies are zod schemas in `shared/src/contracts`, the same ones the
  web form validates with.
- `JobberDayComparison` gains `scheduleEdits: 'off' | 'test' | 'live'`; a row
  gains `change?: { kinds, mode, status, error }`. The web never infers the
  mode from anything else.
- The outbound worker gains one handler per kind. It runs inside the existing
  tick, after the existing tasks, so there is still one writer to Jobber and no
  second process competing for the token.

## Web

- New files: `edit-visit-dialog.tsx`, `team-picker.tsx`, and the hooks in
  `lib/jobber-visit-changes.ts`. The popup and Visit details stay in
  `jobber-visit-popup.tsx`.
- The team picker is used by both the popup and Edit visit.
- A save updates the popup at once and refetches that day only.
- Off: unchanged from today, including the notice text the tests assert.

## Permissions and ownership

- Every route takes the organization from the signed-in user and looks the
  visit up in `JobberVisitImport` by `(organizationId, jobberVisitId)`. A visit
  of another organization is 404.
- Team, schedule, details, complete, retry and withdraw need
  `inspections:manage`, the permission the Schedule's existing send buttons
  need. Delete needs `inspections:manage` and is refused for a visit linked to
  an inspection.
- A team member must be somebody Jobber has put on a visit of the same organization.
- Audit events, one per request, with who, the visit, the kind, the mode and
  the old and new value: `SCHEDULE_VISIT_CHANGE_REQUESTED`,
  `_WITHDRAWN`, `_RETRIED`, and from the worker `_SENT`, `_ABANDONED`.
- No Jobber token or response body is stored or logged.

## Billed calls

- Jobber does not bill per call. A save queues one row; the worker sends one
  mutation and one re-read of that visit. No polling of Jobber.
- The web refetches the day after a save: a database read, no provider call.
- The Schedule's map reads the routes the technician map already keeps. A save
  here must not build a route. A test asserts that requesting a change, in
  `test` and in `live`, makes no call to Mapbox or Google.
- Jobber may email the technician or the client when a visit changes; that is
  Jobber's own setting and happens exactly as when the office edits in Jobber.

## Errors

| What happens | What the office sees |
|---|---|
| Switch off | the notice as today |
| `live` but pushes to Jobber are off | the save is refused: "Sending changes to Jobber is switched off." |
| Not permitted | 403, the button is not offered |
| End before start, a time with Anytime ticked, unknown person | the form names the field |
| Jobber refuses the change | the popup shows Jobber's reason, Retry, Use Jobber's |
| Jobber unreachable | "Sending to Jobber", retried with back-off |

## Testing

One spec file at a time; nothing here needs Docker or a live Jobber.

- A `TEST` row is never selected by the worker, with the switch at `test`,
  `live` or unset.
- The database refuses a `TEST` row with `sentAt` or attempts.
- With the switch at `live`, the day ignores `TEST` rows.
- Each kind sends the right mutation with the whole value; a second edit before
  the first is sent sends only the latest.
- `TEAM` sends every person's Jobber id, and an empty list for nobody.
- A sent change re-reads that one visit and nothing else.
- A visit of another organization is 404 on every route.
- Delete is refused for a visit linked to an inspection.
- A save makes no Mapbox or Google call.
- Web: the picker's search, Select All and Clear; Edit visit's validation; the
  "Test change" tag; the off notice unchanged.

Fixtures use invented names, phones and addresses.

## Unverified — first step of implementation

- Whether Jobber's API can reopen a completed visit. If not, unticking
  Completed points to Jobber.
- `visitEditSchedule` with an end date on a later day than the start, and with
  no time (Anytime), against this account's pinned API version.
- `visitEditAssignedUsers` with more than one id: the app has only ever sent
  one.

Each is one small call against a demo visit, run only when the office says so,
since it writes to Jobber. Until then release 1 can be built and used in
`test`, which sends nothing.

## Not in scope

- Releases 2 to 5.
- Creating a visit or a job from the Schedule.
- Dragging a visit to another person or time.
- Changing how the sync turns visits into inspections.
- Turning the switch on anywhere.

## A job made in Jobber from the small window (2026-12-02)

The office: "create a job here ... and it should reflect in jobber also, that the main point", and "line item should not be required only the client is required". Asked, they chose: a job with no line item is a Jobber job only; Add Line Item lists Jobber's Products & Services with their prices; Save sends to Jobber.

- **Save makes Jobber's job, not this app's.** `POST .../day/jobs` calls `jobCreate` then `visitCreate`: the property this app's building is linked to, the title, the line items, one visit on the day, Anytime, with the person on it. Nothing is created here by the request; the visit is read back through the sync and filed as any visit typed into Jobber -- an inspection when its title names one.
- **Only the client is required.** With no title the visit is named by its line items, so a job of "Move In Inspection" alone is still read as a move-in.
- **A price is Jobber's.** The browser sends a line item's id; the server reads the name and price from Jobber's catalog (read at most once in ten minutes an organization).
- **One press, one job.** `ScheduleJobberJob` holds the request key, and the job's id as soon as Jobber gives it, so a failure before the visit is finished on the next press.
- **Switches.** Sends only with `JOBBER_SCHEDULE_EDITS=live`, the sync on and `JOBBER_BOOKING_ENABLED=true`. With `JOBBER_SCHEDULE_EDITS_LIVE_ONLY` set, only a job assigned to somebody named is sent; one for anybody else, or for nobody, is refused.
- **Not verified against Jobber:** `productOrServices` and its fields, and `lineItems` on `jobCreate`. If the catalog cannot be read the list is empty and a job can still be saved without a line item.

## A request made in Jobber from the small window (2026-12-02)

The office, of the Request tab that only said "coming next": "build this".

- **Save makes Jobber's request, not this app's.** `POST .../day/requests` calls `requestCreate` once: the client and the property this app's building is linked to, the title, and the assessment on the day, Anytime, with the person on it. `notifyTeam` is false. Nothing is created here.
- **Only the client is required.** A property with more than one unit asks which, in the form.
- **The client is read from what is stored**: the property link's `jobberClientId`, else the copy of Jobber's properties. With neither, Save refuses and says to make it in Jobber; Jobber is not asked.
- **One press, one request.** `ScheduleJobberRequest` holds the request key. A press that failed is sent again by the next one; a reply lost after Jobber made the request cannot be told from a failure, as for a job.
- **Switches.** The same as a job: `JOBBER_SCHEDULE_EDITS=live`, the sync on, `JOBBER_BOOKING_ENABLED=true`, and with `JOBBER_SCHEDULE_EDITS_LIVE_ONLY` set only for somebody named.
- **Not on this Schedule.** The Schedule does not draw assessments, so the request is on Jobber's calendar and in its Requests, and the form and the toast say so. Drawing assessments here is a later piece.
- **Not verified against Jobber:** `RequestCreateInput` (`clientId`, `propertyId`, `title`, `assessment`) and `AssessmentCreateInput` (`instructions`, `schedule`). Nothing outside production holds Jobber's credentials, so they are written from another integration's introspection at API version 2025-01-20. A name Jobber refuses creates nothing and Save says so; the first Save on the live account settles it.
- **More Options** is disabled: there is no bigger window for a request yet.

## A start time and a length on the small window (2026-12-03)

The office: "the duration in hours, why it is not changeable?"

- **Anytime, as the form opens**: the day with no clock time. Jobber keeps no length for an Anytime visit, so Duration is not asked for then and nothing about it is sent.
- **Anytime unticked**: a Start time (the Texas clock) and Duration in hours, to the quarter hour, a day at most. The server sends `startAt` and `endAt` with a `time`, the end being the start plus the length -- on the next day when it runs past midnight. The same `{ date, time, timezone }` the Edit visit window already sends.
- For a job's visit and a request's assessment alike (`visitClockFields`, `jobberScheduleOf`). No new call to Jobber.
