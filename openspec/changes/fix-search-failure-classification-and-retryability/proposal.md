# Proposal: Fix Search Failure Classification and Retryability

## Executive Summary
A search that could not run is currently indistinguishable from a search that found nothing — and, worse, a search that could not run *today* can permanently kill the request. This change makes every search failure say what it was, and makes only genuinely permanent failures end a request's life.

## Problem Statement
- **Outages masked as "nothing exists".** `searchWithVariations` swallowed every per-query exception into an empty array. During the three-day Prowlarr `ECONNREFUSED` outage of 2026-11-24, requests reported "No torrents/nzbs found" — the same words a genuine zero-hit search produces — all the way up to the request status. (FIX-1, FIX-2)
- **A dependency blip is a death sentence.** `failed` is a terminal lifecycle state: `recover_stuck_requests` only revisits `searching`/`processing`, and backlog retries only target `awaiting_search`. The search-indexers processor mapped *every* escaped exception to `failed`, so on 2026-11-27 seven requests that had been queued for days were each killed by a single 60-second timeout (`timeout of 60000ms exceeded`). (FIX-3)
- **Three copies of the same loop had drifted.** The multi-group search loop existed three times — the search-indexers processor and the two HTTP search routes. The processor counted failed groups; the routes swallowed the service-boundary throw and answered admins with "No torrents/nzbs found". An admin clicking "Search" saw a different diagnosis for the same outage than the one written to the request. (FIX-4)
- **Blank and truncated messages.** Persisted messages could be blank, or end in a dangling `: ` when the wrapped error carried no message, because four call sites each re-implemented `error instanceof Error ? … : …`. (FIX-4)

## Proposed Changes
1. **Search failure classifier (`src/lib/utils/search-error-classification.ts`):** `classifySearchFailure` / `isTransientSearchFailure` decide `transient` vs `terminal` from structured error codes, HTTP gateway statuses (502/503/504) and message text, walking the `cause` chain to a depth of 5. (FIX-3)
2. **Transient failures stay retryable (`search-indexers.processor.ts`):** an escaped transient failure leaves the request in `awaiting_search` with the reason persisted and a `WARN`; only a terminal failure marks it `failed`. Every status write in the catch path is guarded so a database hiccup cannot mask the original error the queue needs. (FIX-3)
3. **Message normalisation (`src/lib/utils/error-message.ts`):** `describeError` (never blank) and `joinErrorDetail` (never a dangling separator) replace every ad-hoc message builder in the search path. (FIX-4)
4. **One grouped-search implementation (`src/lib/services/grouped-search.service.ts`):** `runGroupedSearch` plus `classifySearchOutcome` (`clean` / `degraded` / `failed`) and `describeSearchFailure` / `describeSearchDegradation`. The processor and both HTTP search routes call it, so all four surfaces report the same diagnosis. (FIX-4)
5. **`searchWithVariations` returns an outcome, not an array:** `VariationSearchOutcome { results, totalQueries, erroredQueries, queryErrors }`, still throwing `All N search queries failed: <firstError>` when nothing answered. (FIX-2, FIX-4)

## Non-goals
- **Admin UI visibility for retryable failures is deliberately deferred.** `RecentRequestsTable.tsx:702` and `RequestCard.tsx:216` only render `errorMessage` for `failed` (and `warn`) statuses, so the reason persisted against a transient `awaiting_search` failure is written but not surfaced. Widening that gate changes what end users see and needs its own design; see the decision record in `design.md`.

## User Impact & Value
- **No more permanent deaths from a blip.** Requests that were previously killed by one timeout stay in `awaiting_search` and are retried by the next search pass.
- **An outage reads as an outage.** "Prowlarr search failed (2/2 groups errored): connect ECONNREFUSED …" replaces "No torrents/nzbs found", in the request record and in the admin UI alike.
- **Partial success is visible.** A search where one of two query variations timed out is labelled degraded instead of silently reported as a full search.
