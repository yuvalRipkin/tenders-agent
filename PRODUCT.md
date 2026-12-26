# Product

## Problem

Small businesses miss government tenders that suit them, because nobody has time to check the procurement site every day.

## What it does

You give the agent a goal and a business profile in free language. Every morning it copies the open tenders from the official source. It goes over every open tender in that copy, removes what cannot fit, looks closer at the unclear cases and at the ones that seem to fit, and returns a short report. Each entry has the submission deadline, a fit score, a short reason and a link to the official page.

It remembers what it has seen, so a second run never alerts twice about the same tender. It does report once when a tender it reported gets another deadline or closes early. And it reminds of a tender from an approved report 7 and 2 days before the deadline.

It is an agent and not a bot: it works out from free text what a person wants, and chooses its next step from what it finds. A delivery channel only carries the report. It is Telegram, where one button approves each report before it is sent. Reminders ask first too, unless they are set to go out by themselves.

**Everything here is available to the agent.** What a person can see or do on a page or in a command, the agent can use in the conversation too, and it connects them: the company facts, the triage of a tender, the search and the reports. A new page or ability is finished only then. What is still missing is listed under Scope.

### At any hour

The official site allows automated visits only in the morning. Because the agent works from its own copy, it can run at any hour. A tender that is published at noon reaches it the next morning, so each result says when the site was last read.

The person can write to it at any hour, in free language, in Hebrew or English:

- **Ask**, such as which cyber tenders close this month, what a tender includes, or what it found so far
- **Ask for advice** on certain tenders, by name, by number or with "this one": can we bid, what is missing, which papers and dates matter, or which of two is better. The agent answers from the triage and the company facts together, and shows the conditions with their pages under its words
- **Ask for a triage.** On the web it runs inside the conversation, with its questions. In Telegram the agent says which command starts one, because it cannot start one there yet
- **Say what is relevant.** Later tenders are judged with that in mind, and a tender that is not relevant gets no more updates or reminders
- **Tell what changed**, in the search or in the company, such as "we hired two testers and got ISO 27001". The agent works out which details to change, asks for what is missing, and saves them only after a yes. A new business is described the same way
- **See and take back.** The agent shows what is written about the business and which changes were saved, and goes back to what was there before one

It answers in Telegram, or in a terminal. There are no commands to learn. See Conversation in [DESIGN.md](DESIGN.md).

### Triage of a tender

A tender page shows too little to decide by. The conditions are in its documents, often over a hundred pages. Three tools read them, when the person asks:

- **Tender card:** every threshold condition with its quote and page, whether the company meets it, what is missing, how offers are scored, the main risks, and a recommendation: go, check first, or no
- **Dates and papers:** every date (questions, conference, submission, how long the offer and its guarantee bind) and every paper to hand in, each with its quote and page. When the documents and the official page give different dates, it says so
- **Ask a tender:** a question in free language, answered with quotes and pages, or "not found in the documents"

A condition is shown only with words that code found in the document. When a fact about the company is missing, the answer is "unknown" and not a guess. Pages that could not be read are listed. More tools of this kind can follow, such as what changed since the last version.

### On the web

A public demo for people who have never seen the agent: the tenders that fit a made-up company, tenders by type of business, the triage of a tender with questions about the company before it, a company form, a conversation with the agent, and a replay of two runs, in English and Hebrew. It shows saved data and says so. The conversation is the real one, on the saved tenders, with a daily spending limit for all visitors together. On a host without a server there are saved answers instead. The questions before a triage are only in the demo so far. A private version for daily use, connected to the running agent, can follow.

### For other agents

Another agent can connect and search the saved tenders, also by type of business (15 types, such as software, medical or construction), read one, see which matched the profile and why, and send feedback on a match. Its feedback is kept apart from a person's.

## Scope of the first version

In scope:

- One official source, mr.gov.il
- A daily copy of all open tenders: their fields, topics, and the names and links of their documents. Not the documents themselves, which are downloaded only for a triage
- One demo profile: a small software and automation company of 20 to 50 employees (development, information systems, AI, integrations, cyber services), excluding hardware supply and manpower. Three more made-up businesses (medical supplies, training, building) are for testing
- One person with several businesses: a daily search, report and reminders for each, and one chat that talks about one business at a time
- Discovery, filtering, investigation of unclear tenders, and a reasoned report
- Memory, duplicate prevention and deadline reminders
- Accuracy evaluation and run metrics
- Triage of one tender from its documents, on request, with the company facts that the person told the agent, or made-up ones for a demo

Out of scope: municipalities and government companies, a web app that is connected to the running agent, multiple users, payments, OCR, and writing or submitting bids.

Not available to the agent in the conversation yet: starting a real triage, a free question about the documents, and a reminder on a day that the person chooses.

Not approved yet: a triage of the best tenders every day, which costs money each time.

## Success

| Measure | Target |
| --- | --- |
| Real report from live, open tenders | At least 1 |
| Repeated alerts when the same run is repeated | 0 |
| Relevant tenders among the first 10 alerts, judged by Yuval | At least 7 |
| Tenders removed before the model sees them | Recorded for every run |
| Model cost | Recorded for every run |
| Threshold conditions found in 10 real booklets, against a list made by hand | All |
| Quotes that are on the page the card names | 100% |
| Conditions shown as met that are not | 0 |
| Questions whose answer is in the passages that the search finds | At least 9 of 10 |

The last four rows are the test of the tender card, and they were set before any real booklet was read. A first check on 5 booklets shows what to fix, and is too small for an accuracy number. Until the card meets all four on 10 booklets, it is marked "experimental" and never says "go".

The list of dates and papers was tried on the same 10 real tenders. It found every date, and 126 of 142 papers on the first run (138 after fixes made on the same tenders). It is experimental and says that it may miss a paper. Its targets are a decision for Yuval.

The project is not described as finished work, on a CV or elsewhere, until scheduled runs produce real reports.

## Open decisions

- Whether other agents may connect without SSH, which needs a login
