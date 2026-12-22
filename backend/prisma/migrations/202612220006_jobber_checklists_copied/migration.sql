-- Jobber's two checklists, copied into this app's own (the office, 2026-12-22,
-- told the list starts empty: "clones this also"). Read from Jobber's Settings
-- > Checklists that day, by eye of its editor and changing nothing there:
-- "Maintenance" (attached to new jobs by itself, as in Jobber) and "HVAC
-- Inspection" (not). Sections, questions and a dropdown's choices are as
-- Jobber has them, repeats and spelling included. A question Jobber shows as a
-- one-line box is a Short answer here: its editor does not say which of its
-- one-line kinds it is.
--
-- One of each for every organization that has none by that name; an
-- organization made later starts with none and makes its own.

INSERT INTO "Checklist" ("id", "organizationId", "name", "autoAttachJobs", "items", "updatedAt")
SELECT gen_random_uuid(), o."id", 'Maintenance', true, $items$[
 {
  "kind": "SECTION",
  "label": "Job#1:",
  "options": [],
  "required": false
 },
 {
  "kind": "DROPDOWN",
  "label": "Description:",
  "options": [
   "Repaired existing Faucet",
   "Installed a new Faucet",
   "Repaired Leak under sink",
   "Need to come back",
   "Needs a plumber",
   "Unclogged Garbage Disposal",
   "Installed New Garbage Disposal",
   "Repaired Dishwasher",
   "Dishwasher is damaged, needs a new dishwasher",
   "Installed GFCI",
   "Repaired Existing Microwave",
   "Installed New Microwave",
   "Microwave is Damage, Needs to Be Replaced",
   "Repaired Leak in Shower",
   "Replaced Shower Head",
   "Replaced Shower Cartriges",
   "Repaired Leaking Toilet",
   "Installed Code Work \"C\" Ring",
   "Installed Door Viewer",
   "Replaced light bulbs",
   "Installed Dead Bolt",
   "Installed Door Knob/Lock",
   "Paint Wall",
   "Installed Door Stoppers",
   "Repaired Door Latch",
   "Repaired Ceiling Fan",
   "Installed a New Ceiling Fan",
   "Ceiling Fan is Damaged, Needs to be Replaced",
   "A/C Vents"
  ],
  "required": false
 },
 {
  "kind": "SHORT_ANSWER",
  "label": "Time Spent:",
  "options": [],
  "required": false
 },
 {
  "kind": "LONG_ANSWER",
  "label": "Other Job Description, please type:",
  "options": [],
  "required": false
 },
 {
  "kind": "SECTION",
  "label": "Job#2:",
  "options": [],
  "required": false
 },
 {
  "kind": "DROPDOWN",
  "label": "Description:",
  "options": [
   "Repaired existing Faucet",
   "Installed a new Faucet",
   "Repaired Leak under sink",
   "Need to come back",
   "Needs a plumber",
   "Unclogged Garbage Disposal",
   "Installed New Garbage Disposal",
   "Repaired Dishwasher",
   "Dishwasher is damaged, needs a new dishwasher",
   "Installed GFCI",
   "Repaired Existing Microwave",
   "Installed New Microwave",
   "Microwave is Damage, Needs to Be Replaced",
   "Repaired Leak in Shower",
   "Repaired Leak in Shower",
   "Replaced Shower Cartriges",
   "Repaired Leaking Toilet",
   "Installed Code Work \"C\" Ring",
   "Installed Door Viewer",
   "Replaced light bulbs",
   "Installed Dead Bolt",
   "Installed Door Knob/Lock",
   "Paint Wall",
   "Installed Door Stoppers",
   "Repaired Door Latch",
   "Repaired Ceiling Fan",
   "Installed a New Ceiling Fan",
   "Ceiling Fan is Damaged, Needs to be Replaced",
   "A/C Vents"
  ],
  "required": false
 },
 {
  "kind": "SHORT_ANSWER",
  "label": "Time Spent:",
  "options": [],
  "required": false
 },
 {
  "kind": "LONG_ANSWER",
  "label": "Other Job Description, please type:",
  "options": [],
  "required": false
 },
 {
  "kind": "SECTION",
  "label": "Job#3:",
  "options": [],
  "required": false
 },
 {
  "kind": "DROPDOWN",
  "label": "Description:",
  "options": [
   "Repaired existing Faucet",
   "Installed a new Faucet",
   "Repaired Leak under sink",
   "Need to come back",
   "Needs a plumber",
   "Unclogged Garbage Disposal",
   "Installed New Garbage Disposal",
   "Repaired Dishwasher",
   "Dishwasher is damaged, needs a new dishwasher",
   "Installed GFCI",
   "Repaired Existing Microwave",
   "Installed New Microwave",
   "Microwave is Damage, Needs to Be Replaced",
   "Repaired Leak in Shower",
   "Repaired Leak in Shower",
   "Replaced Shower Cartriges",
   "Repaired Leaking Toilet",
   "Installed Code Work \"C\" Ring",
   "Installed Door Viewer",
   "Replaced light bulbs",
   "Installed Dead Bolt",
   "Installed Door Knob/Lock",
   "Paint Wall",
   "Installed Door Stoppers",
   "Repaired Door Latch",
   "Repaired Ceiling Fan",
   "Installed a New Ceiling Fan",
   "Ceiling Fan is Damaged, Needs to be Replaced",
   "A/C Vents"
  ],
  "required": false
 },
 {
  "kind": "SHORT_ANSWER",
  "label": "Time Spent:",
  "options": [],
  "required": false
 },
 {
  "kind": "LONG_ANSWER",
  "label": "Other Job Description, please type:",
  "options": [],
  "required": false
 },
 {
  "kind": "SECTION",
  "label": "Job#4:",
  "options": [],
  "required": false
 },
 {
  "kind": "DROPDOWN",
  "label": "Description:",
  "options": [
   "Repaired existing Faucet",
   "Installed a new Faucet",
   "Repaired Leak under sink",
   "Repaired Leak under sink",
   "Needs a plumber",
   "Unclogged Garbage Disposal",
   "Installed New Garbage Disposal",
   "Installed New Garbage Disposal",
   "Dishwasher is damaged, needs a new dishwasher",
   "Installed GFCI",
   "Repaired Existing Microwave",
   "Installed New Microwave",
   "Microwave is Damage, Needs to Be Replaced",
   "Repaired Leak in Shower",
   "Repaired Leak in Shower",
   "Replaced Shower Cartriges",
   "Repaired Leaking Toilet",
   "Installed Code Work \"C\" Ring",
   "Installed Door Viewer",
   "Replaced light bulbs",
   "Installed Dead Bolt",
   "Installed Door Knob/Lock",
   "Paint Wall",
   "Installed Door Stoppers",
   "Repaired Door Latch",
   "Repaired Ceiling Fan",
   "Installed a New Ceiling Fan",
   "Ceiling Fan is Damaged, Needs to be Replaced",
   "A/C Vents"
  ],
  "required": false
 },
 {
  "kind": "SHORT_ANSWER",
  "label": "Time Spent:",
  "options": [],
  "required": false
 },
 {
  "kind": "LONG_ANSWER",
  "label": "Other Job Description, please type:",
  "options": [],
  "required": false
 }
]$items$::jsonb, CURRENT_TIMESTAMP
FROM "Organization" o
WHERE NOT EXISTS (
  SELECT 1 FROM "Checklist" c WHERE c."organizationId" = o."id" AND lower(c."name") = lower('Maintenance')
);

INSERT INTO "Checklist" ("id", "organizationId", "name", "autoAttachJobs", "items", "updatedAt")
SELECT gen_random_uuid(), o."id", 'HVAC Inspection', false, $items$[
 {
  "kind": "SECTION",
  "label": "Filter Size",
  "options": [],
  "required": false
 },
 {
  "kind": "SHORT_ANSWER",
  "label": "Filter 1",
  "options": [],
  "required": false
 },
 {
  "kind": "SHORT_ANSWER",
  "label": "Filter 2",
  "options": [],
  "required": false
 },
 {
  "kind": "SHORT_ANSWER",
  "label": "Filter 3",
  "options": [],
  "required": false
 },
 {
  "kind": "SHORT_ANSWER",
  "label": "Filter 4",
  "options": [],
  "required": false
 },
 {
  "kind": "SECTION",
  "label": "Thermostat",
  "options": [],
  "required": false
 },
 {
  "kind": "SHORT_ANSWER",
  "label": "Temperature",
  "options": [],
  "required": false
 },
 {
  "kind": "SECTION",
  "label": "A/C Unit",
  "options": [],
  "required": false
 },
 {
  "kind": "DROPDOWN",
  "label": "Refrigerant Type",
  "options": [
   "R-22",
   "R-410A"
  ],
  "required": false
 },
 {
  "kind": "SECTION",
  "label": "Coil Guards",
  "options": [],
  "required": false
 },
 {
  "kind": "SHORT_ANSWER",
  "label": "Notes:",
  "options": [],
  "required": false
 },
 {
  "kind": "SECTION",
  "label": "Inlet/Outlet Lines",
  "options": [],
  "required": false
 },
 {
  "kind": "SHORT_ANSWER",
  "label": "Notes:",
  "options": [],
  "required": false
 },
 {
  "kind": "SECTION",
  "label": "Attic",
  "options": [],
  "required": false
 },
 {
  "kind": "SHORT_ANSWER",
  "label": "Float Switch",
  "options": [],
  "required": false
 },
 {
  "kind": "DROPDOWN",
  "label": "Install",
  "options": [
   "Existing Float Switch",
   "Installed a new Float Switch"
  ],
  "required": false
 },
 {
  "kind": "SECTION",
  "label": "Drip Pan",
  "options": [],
  "required": false
 },
 {
  "kind": "SHORT_ANSWER",
  "label": "Notes:",
  "options": [],
  "required": false
 },
 {
  "kind": "SECTION",
  "label": "Media Filter",
  "options": [],
  "required": false
 },
 {
  "kind": "SHORT_ANSWER",
  "label": "Notes:",
  "options": [],
  "required": false
 },
 {
  "kind": "SECTION",
  "label": "Furnace",
  "options": [],
  "required": false
 },
 {
  "kind": "SHORT_ANSWER",
  "label": "Notes",
  "options": [],
  "required": false
 }
]$items$::jsonb, CURRENT_TIMESTAMP
FROM "Organization" o
WHERE NOT EXISTS (
  SELECT 1 FROM "Checklist" c WHERE c."organizationId" = o."id" AND lower(c."name") = lower('HVAC Inspection')
);
