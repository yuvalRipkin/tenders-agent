# Product

## Problem

Small businesses miss government tenders that suit them, because nobody has time to check the procurement site every day.

## What it does

You give the agent a goal and a business profile in free language. It searches the official source, removes what cannot fit, looks closer at the unclear cases, and returns a short report. Each entry has the submission deadline, a fit score, a short reason and a link to the official page.

It remembers what it has seen, so a second run never alerts twice about the same tender. It does report a changed status or deadline, and a deadline that is getting close.

It is an agent and not a bot: it has no commands or buttons, and it chooses its next step from what it finds. A delivery channel only carries the report.

## Scope of the first version

In scope:

- One official source, mr.gov.il
- One demo profile. Proposed: a small software and automation company (development, information systems, AI, integrations), excluding hardware supply and manpower
- Discovery, filtering, investigation of unclear tenders, and a reasoned report
- Memory, duplicate prevention and deadline reminders
- Accuracy evaluation and run metrics

Out of scope: municipalities and government companies, a web interface, multiple users, payments, OCR, and writing or submitting bids.

Only if everything else is finished: threshold conditions from digital PDFs, each with a quote and page number, and no answer when unsure.

## Success

| Measure | Target |
| --- | --- |
| Real report from live, open tenders | At least 1 |
| Repeated alerts when the same run is repeated | 0 |
| Relevant tenders among the first 10 alerts, judged by Yuval | At least 7 |
| Tenders removed before the model sees them | Recorded for every run |
| Model cost | Recorded for every run |

The project is not described as finished work, on a CV or elsewhere, until scheduled runs produce real reports.

## Open decisions

- The final demo profile
- How the report is delivered
