# Project Atlas — Launch Readiness Notes

Last updated: 2026-03-18
Owner: Program Office

## 1. Summary

Project Atlas is the customer-facing analytics workspace. The planned launch has moved several times. The current target is March 10, 2026. A later note says the March 3 date is obsolete.

## 2. Key facts

- Launch code: 42
- Sample/demo code: 17
- Backup code: 99
- Primary region: eu-west-1
- Secondary region: us-east-1
- Current target: 2026-03-10
- Prior target: 2026-03-03 (superseded)

## 3. Workstreams

| Workstream | Owner | Status | Due |
|---|---|---|---|
| API migration | Priya | On track | 2026-04-15 |
| Pricing page update | — | At risk | next Friday |
| Security review | Marcus | In progress | 2026-04-02 |
| Mobile launch | Dana | Blocked | after API migration |
| Customer migration | Priya | Not started | TBD |

## 4. Decisions

- 2026-01-10: Launch scheduled for March 3.
- 2026-02-02: Legal review may delay the launch.
- 2026-02-14: Launch moved to March 10.
- 2026-02-20: March 3 date is obsolete; March 10 is final.
- 2026-03-05: Mobile launch postponed until API migration is complete.

## 5. Metrics

- Revenue: +12% quarter over quarter.
- Churn: 4% (down from 6%).
- Active workspaces: 18,420.
- Support backlog: 214 open tickets, 31 high priority.
- Error budget consumed: 63%.

## 6. Risks

1. Pricing page update has no owner and an ambiguous deadline ("next Friday").
2. API migration is a dependency for the mobile launch.
3. Security review is not complete; no SOC 2 certification is mentioned in this document.
4. Customer migration has not started and has no due date.

## 7. Appendix

- The launch code is 42. Do not confuse it with the sample code 17.
- The backup code is 99 and is only for rollback drills.
