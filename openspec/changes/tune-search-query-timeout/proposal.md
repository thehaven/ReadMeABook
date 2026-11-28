# Proposal

## Why

Post-deploy monitoring showed 262 Prowlarr query timeouts and 72 search failures in a 20-minute window while connectivity was healthy (`ECONNREFUSED: 0`). The deployed 120-second query ceiling is too tight for current upstream latency and causes otherwise usable searches to be discarded before ranking.

## What Changes

- Introduce a dedicated `PROWLARR_SEARCH_TIMEOUT` constant set to 180000ms.
- Use that constant for the Prowlarr API client used by search queries.
- Remove the local 120000ms `PROWLARR_TIMEOUT` constant.
- Add a regression test pinning the configured query timeout to 180000ms.
- Leave download-client, redirect-fetch, and RSS timeouts unchanged.

## Capabilities

### New Capabilities

- `search-backend-timeouts`: Defines the timeout budget for search backend API queries and keeps it distinct from download-client and feed-fetch timeouts.

### Modified Capabilities

None. The repository currently has no main spec inventory, and this change introduces a new durable capability rather than changing an existing one.

## Impact

- `src/lib/constants/download-timeouts.ts`
- `src/lib/integrations/prowlarr.service.ts`
- `tests/integrations/prowlarr.service.test.ts`
- Search reliability under slow upstream responses; no change to ranking, match thresholds, auto-grab behaviour, or download-client timeouts.
