# Sample data for RLM Studio

Attach one of these files with the **Attach** button, or paste its contents into **Paste context**.

| File | What it contains | Good test |
|---|---|---|
| `project_atlas.md` | Project notes with conflicting dates, owners, metrics, and a missing SOC 2 statement | Find the current launch date, flag unowned work, extract action items |
| `support_tickets.csv` | 36 synthetic support tickets with priorities, statuses, owners, and duplicate-charge cases | Count open high-priority tickets, find missing owners, summarize refund themes |
| `incident_log.txt` | 360 synthetic incident log lines with services, teams, status codes, and timestamps | Count 5xx errors, identify affected services, build a timeline |
| `vendor_review.json` | Eight vendors with cost, category, SOC 2 status, residency, and notes | Compare vendors, find unconfirmed SOC 2 reports, calculate cost differences |
| `research_notes.md` | Messy research notes with claims, contradictions, evidence gaps, and a prompt-injection excerpt | Summarize the strongest claim, the main contradiction, and the biggest gap |

## Suggested settings

- Simple extraction or yes/no questions: **Agent steps 4–6**, **Recursion depth 0**
- Contradiction or multi-document analysis: **Agent steps 6–8**, **Recursion depth 1**
- Recursive sub-agent demonstration: **Agent steps 8**, **Recursion depth 2**
- Long log analysis: **Agent steps 8–10**, **Recursion depth 1**

The files are synthetic and safe to share. The prompt-injection line in `research_notes.md` is intentional test data.
