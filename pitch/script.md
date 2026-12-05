# Déjà Due: 3-minute script (Kyle's version, refined)

Your own flow and wording, with the facts fixed and the filler cut.
473 words: about 2:50 at a normal pace (170 words a minute), 3:09 if you go slow. The three cuts at the bottom save about 15 s.
`→` means press the right arrow. Stage directions are in [brackets].

---

## 1 · Cover (5 s)

Hi, I'm Kyle, and this is Déjà Due: stop finding the same crack twice.

→

## 2 · 75 of 76 (16 s)

In the hackathon data, I looked at bridges inspected twice.
75 of 76 deficiencies from the last inspection were written up again, unchanged. Only one was fixed in between.
So I wanted to close that loop, and keep track of every crack until it's fixed.

→

## 3–5 · How it works today (14 s)

Here's how it works today. An inspector goes to the site, finds deficiencies, and writes them up with photos.
→ The inspection engineer reviews and signs the report,
→ and the maintenance engineer assigns the work to the district crews.

→

## 6 · Zoom in (15 s)

But two things break here.
[wait for ① ②] First, some findings never become work orders. They keep getting pushed back by priority.
Second, nothing links a work order to the inspection. A work order doesn't say which finding it fixes, so nobody has the context.

→

## 7 · Déjà due (9 s)

So nothing is tracked, and two years later the same crack shows up in the next inspection.
Déjà vu. We call it déjà due.

→

## 8 · Not just one bridge (14 s)

And it's not one bridge. 225 of 307 findings are past due, with nothing on record.
And only 2 of 28 ASAP findings got a work order within 30 days. They say ASAP, but they're not handled that way.

→

## 9 · Grok reads (12 s)

So here's my solution. Grok reads the inspection report and lists every deficiency.
[déjà due tags appear] Each one gets an ID and a due date, and it's linked to the inspection, and back to the last one.

→

## 10 · Grok builds work orders (17 s)

Then, from the open deficiencies, Grok proposes work orders.
[lines draw] Sometimes it merges two into one visit, so they don't go out separately.
It weighs who can do the work, how soon it's due, the winter rule and the crew calendar.
[stamp] Code checks it, and the maintenance engineer approves.

→

## 11 · Fixed and confirmed (4 s)

So nothing falls through, and déjà due doesn't happen again.

→

## 12 · Four moments (11 s)

So Grok steps in at four moments: it reads the report, matches the photos to each deficiency, merges and splits the work orders, and gives the engineer advice.
Let me show you.

[switch to the app]

---

## Demo (about 50 s of talking)

**Upload (10 s)**
You can upload any PDF here, or use the hackathon kit. Grok takes a little while to read a full report, so I'll run the Ashfield one.

**While it's processing (12 s)**
Right now Grok is reading it. It extracts the deficiencies, builds the list, and pulls the photos from the report that match each one.

**DME review (25 s)**
When it's done, it goes to the maintenance engineer. As the DME, I open the report and see how the deficiencies became work orders.
Some are merged into one, and each goes to a crew based on its capacity.
I can reassign one, split it, or add another work order. Then I approve them all and release them.

**Crew (10 s)**
And on the crew side, BRG1, bridge crew 1, sees its work orders, does the work, and updates them.

[back to the deck, press End]

---

## 13 · Close (7 s)

Every finding gets an owner, a due date, and a work order that closes it. Thank you so much.

---

## What I changed from your take

- "dependencies" → **deficiencies** (the speech-to-text kept swapping it).
- "district grid" → **district crews**; "Grok ways" → **Grok weighs**; "exact findings" → **ASAP findings**.
- The numbers: **225 of 307** findings past due (you said 707 once), and **2 of 28** ASAP findings got a work order within 30 days.
- The two problems are now said as "First… Second…", which matches the ① ② boxes on slide 6.
- "Déjà vu" stays, followed by "we call it déjà due", so the name lands.
- "It finally did it" became the line on slide 11, so that slide has something to say.

## If you run long

- On slide 8, drop "They say ASAP, but they're not handled that way."
- In the demo, cut "I can reassign one, split it, or add another work order."
- Skip the crew view.
