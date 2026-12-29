# Plix body cameras

The technicians' Plix cameras in the console (2026-12-30): who is on shift and recording, a live
view, the day's recordings with what was said, and each camera's shift time beside the timesheet.

Plix's own API reference: <https://docs.plix.ai>. Everything here follows it. Until a key exists,
nothing has been tried against Plix itself.

## Turning it on

1. In Plix, under **Settings, API**, make a key once Plix has approved the request.
2. In the server's environment set `PLIX_API_KEY`, and `PLIX_ORGANIZATION_ID` to the id of the
   organization whose key it is. Both, or the cameras stay off. Never in a `NEXT_PUBLIC_` variable
   and never in the repository: the key opens live video.
3. Restart the API. It reads the cameras within a minute, and the page fills in by itself.
4. On **Roles**, give the three permissions below to whoever should have them. No starter role has
   any of them.
5. On **Timesheets**, answer "Camera to match" for any name in Plix that is not exactly a
   technician's.

| Variable                 | Default | What it does                                                        |
| ------------------------ | ------- | ------------------------------------------------------------------- |
| `PLIX_API_KEY`           | none    | The key.                                                            |
| `PLIX_ORGANIZATION_ID`   | none    | Whose key it is. Every other organization has no cameras.           |
| `PLIX_LIVE_DAILY_MINUTES`| 120     | Live view a day, for the whole office, Texas days.                  |
| `PLIX_LIVE_VIEW_MINUTES` | 10      | One live view, before it asks whether anybody is still watching.    |
| `PLIX_READING_ENABLED`   | true    | `false` stops the once-a-minute reading on this server.             |

## Permissions

| Key               | Lets somebody                                                                    |
| ----------------- | -------------------------------------------------------------------------------- |
| `cameras:read`    | See the cameras, shift times, the list of recordings, and the hours on Timesheets |
| `cameras:watch`   | Open a live view, and play a recording                                           |
| `cameras:control` | Start and stop a shift or a recording from the console                           |

Matching a camera to a technician takes `cameras:read` and `inspections:manage`. An API client can
be given `cameras:read` and never the other two. Every live view, recording opened, command sent and
match made is in the audit log with the person's name.

## What calls Plix, and how often

A page left open calls Plix for nothing. The browser never holds the key.

| What                  | Calls                                                                                     | Bound                                                                  |
| --------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Reading the cameras   | One a minute, for the whole office                                                        | A row in the database is claimed first, so two servers still make one  |
| List of recordings    | One to three a day looked at, kept 5 minutes for today and 15 for another day, for everybody | 60 an hour                                                          |
| Playing a recording   | One for the video, one for the words                                                      | Somebody pressing play; asked again only when a link has run out       |
| Live view             | One to start, one each 10 to 30 seconds while it is open, one to stop                     | Minutes a day, minutes a view, one view a person, stopped when the page goes |
| A command             | One                                                                                       | Somebody pressing the button                                           |

When Plix says to slow down, the reading waits as long as it was told to.

## Shift times

Plix says whether a camera is on shift now. It keeps no history of shifts, so the server writes one
down: each minute it compares what Plix says with the shift it has open.

- Times are right to about a minute, and start on the day the key goes in. There is nothing from before.
- A camera not heard from in half an hour is **silent**. Its shift is counted to when it was last heard.
- A shift silent for four hours is ended there.
- When the server could not reach Plix for a while, a shift that began or ended meanwhile says
  between which two times.

The timesheet's own hours are never changed by any of this. Beside them, a day more than 15 minutes
apart is yellow, or a week more than an hour (`shared/src/contracts/plix-cameras.ts`).

## What is kept, and what is not

Kept: each camera's last known state, the shifts, which name is which technician, and who watched
what and for how long. Not kept: any video, sound, transcript, video address, or a camera's
location. Location is left out on purpose: the office sees where technicians are in office hours
only, and a camera would tell it at any hour.

## When something is wrong

| The page says                        | What it is                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------------ |
| The cameras are not connected yet    | No key, or no organization id, on the server                                               |
| Plix has not answered since…         | The last reads failed; the reason is beside it. The last facts stay on the page             |
| …'s camera did not answer            | The camera sent no picture within a minute: off, or out of signal                          |
| Live view is used up for today       | The day's minutes are gone; opens again at midnight in Texas                               |
| Live view has to wait                | Plix opens no other view for some minutes after one that showed no picture, on any camera  |
| The camera was not asked             | Plix refused the command. Shifts from the console work only if Plix turned them on          |
| Asked to end the shift… and nothing  | The camera did not obey within three minutes. Plix takes the request either way             |
