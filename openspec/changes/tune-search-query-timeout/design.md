# Design

## Context

Search queries currently use a local 120000ms timeout in the Prowlarr integration. Post-deploy evidence showed that healthy connectivity and slow upstream responses still produced a high volume of query timeouts and failed searches. Download-client, torrent-fetch, redirect-fetch, and RSS timeouts are separate concerns and were already tuned or intentionally left unchanged.

## Goals / Non-Goals

**Goals:**
- Give Prowlarr search API queries enough time to survive observed upstream latency.
- Keep timeout responsibilities explicit and independently testable.
- Preserve ranking, matching, auto-grab behaviour and all other timeout budgets.

**Non-Goals:**
- Changing match thresholds or result acceptance rules.
- Changing download-client RPC, torrent download, redirect-fetch, or RSS feed timeouts.
- Changing scheduler concurrency or backlog pacing.

## Decisions

- Add a dedicated search query timeout constant set to 180000ms and use it for the Prowlarr API client. This aligns the client budget with upstream tuning evidence while keeping the change isolated from other timeout paths.
- Remove the local 120000ms constant so there is one source of truth for the search query budget.
- Add a targeted regression test that asserts the configured client timeout is 180000ms. The alternative of relying only on runtime logs was rejected because it would not catch accidental regressions at build time.

## Risks / Trade-offs

- Slow searches can occupy a worker for up to 180000ms → accepted because alternative query variations already fail over and the previous ceiling was discarding usable responses.
- Longer timeout may delay surfacing a genuinely dead backend → mitigated by existing per-query error propagation and scheduler retries.

## Migration Plan

Deploy the application change normally. No schema migration or data migration is required. Rollback by restoring the previous image tag; no stored state depends on the new value.

## Open Questions

None.
