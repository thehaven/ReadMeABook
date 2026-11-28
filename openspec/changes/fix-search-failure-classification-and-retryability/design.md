# Design: Fix Search Failure Classification and Retryability

## Architecture Overview

```mermaid
flowchart TD
    A[search-indexers.processor] --> B[runGroupedSearch]
    R1[POST /api/audiobooks/search-torrents] --> B
    R2[POST /api/requests/:id/interactive-search] --> B
    B --> C[ProwlarrService.searchWithVariations]
    C -->|every variation threw| D[throw All N search queries failed: first]
    C -->|at least one answered| E[VariationSearchOutcome]
    D --> F[erroredGroups counted, reason kept]
    E --> G[totalQueries / erroredQueries summed]
    F --> H[classifySearchOutcome]
    G --> H
    H -->|clean| I[Zero hits are genuine zero hits]
    H -->|degraded| J[describeSearchFailure / describeSearchDegradation]
    H -->|failed| J
    A -->|escaped exception| K[classifySearchFailure]
    K -->|transient| L[awaiting_search + WARN, rethrow]
    K -->|terminal| M[failed + ERROR, rethrow]
```

## Detailed Component Design

### 1. `src/lib/utils/search-error-classification.ts` (FIX-3)
`isTransientSearchFailure(error)` inspects the error and every `cause` up to `MAX_CAUSE_DEPTH = 5`, in priority order:

| Signal | Examples | Verdict |
|---|---|---|
| Structured code in `TRANSIENT_ERROR_CODES` | `ETIMEDOUT`, `ECONNREFUSED`, `ECONNRESET`, `ECONNABORTED`, `EPIPE`, `EHOSTUNREACH`, `ENETUNREACH`, `EAI_AGAIN`, `UND_ERR_CONNECT_TIMEOUT`, `UND_ERR_HEADERS_TIMEOUT`, `UND_ERR_BODY_TIMEOUT` | transient |
| `error.response.status` in `{502, 503, 504}` | gateway answered, upstream did not | transient |
| Message pattern | `timeout`, `timed out`, `socket hang up`, `network error`, the codes above | transient |
| `ENOTFOUND` | ambiguous — see below | judgement call |
| anything else | 401/403 config rejections, `All 2 search queries failed: Unknown error` | terminal |

**The `ENOTFOUND` judgement call.** `getaddrinfo ENOTFOUND prowlarr.lan` and `connect ENOTFOUND 10.0.0.7:9696` are name-resolution or connect failures against a target the host may recover; they stay retryable. A bare `ENOTFOUND` naming no target and showing no connect/DNS verb cannot be attributed to reachability, and treating it as transient would keep a logically broken request in the retry queue forever, so it is terminal. `classifySearchFailure` is the `transient | terminal` wrapper used for logging.

**Scope.** This classifier is applied *only* to exceptions escaping the processor. The "search returned nothing / some groups errored" path already leaves the request in `awaiting_search` and needs a message, not a status decision.

### 2. `src/lib/utils/error-message.ts` (FIX-4)
- `describeError(error)` — an `Error` with a non-blank message yields that message; everything else (non-`Error` throws, `null`, blank messages) collapses to `Unknown error`. The return value is never blank.
- `joinErrorDetail(prefix, detail)` — composes `prefix: detail`, or the prefix alone when the detail is empty, so a persisted message never ends in a dangling `: `.

Non-`Error` throws are pinned to `UNKNOWN_ERROR` rather than their string form because the message we persist is a description, not a verbatim echo of an arbitrary throw value — the contract the FIX-1/2 service boundary and its tests already established.

### 3. `VariationSearchOutcome` (`src/lib/integrations/prowlarr.service.ts`)
`searchWithVariations` returns `{ results, totalQueries, erroredQueries, queryErrors }` instead of `TorrentResult[]`. `queryErrors` holds one normalised (never blank) reason per failed variation, in query order.

The throw is kept for the one case where there is no answer to describe at all: **every** variation failed → `throw new Error('All N search queries failed: <firstError>')`.

### 4. `src/lib/services/grouped-search.service.ts` (FIX-4)
`runGroupedSearch(prowlarr, title, author, indexersConfig, options)` replaces the three drifted copies of the loop. It groups indexers by category, tolerates a group that throws, and returns:

```typescript
interface GroupedSearchOutcome {
  results: TorrentResult[];
  totalGroups: number;
  erroredGroups: number;   // groups where the service threw
  totalQueries: number;    // variations attempted across groups that answered
  erroredQueries: number;  // variations that failed across those groups
  firstErrorMessage?: string; // group failure takes precedence over query failure
}
```

Classification:

| State | Condition | Meaning |
|---|---|---|
| `clean` | no group and no query failed | zero hits are genuine zero hits |
| `degraded` | some groups or variations failed, something answered | partial evidence |
| `failed` | `erroredGroups > 0 && results.length === 0` | no search completed at all |

`describeSearchFailure(outcome)` returns the diagnosis sentence or `null`; callers must not emit a plain zero-hits message when it is non-null. `describeSearchDegradation(outcome)` returns the compact `(degraded: …)` tally appended to messages that did return results, or `null`.

Message shapes emitted by callers:
- `Prowlarr search failed (2/2 groups errored): connect ECONNREFUSED 127.0.0.1:9696`
- `Prowlarr search degraded (1/2 query variations failed): timeout of 60000ms exceeded`
- `Found 1 results (degraded: 1/2 groups errored)`

The processor appends `. Will retry automatically.` to the failure sentence, keeps blocklist-exhaustion precedence (and appends the outage tally to it), and uses `groupLogLevel: 'info'` with its job-scoped logger so the `jobEvent` trail is unchanged.

### 5. Processor outer catch (FIX-3)
```typescript
const failureKind = classifySearchFailure(error);
const message = describeError(error);
// transient  -> WARN, status awaiting_search, errorMessage, lastSearchAt, rethrow
// terminal   -> ERROR, status failed, errorMessage, rethrow
```
Both writes are wrapped in their own `try/catch`: the queue still needs the original error for its retry accounting, and a database hiccup must not replace it. The same guard applies to the success-path `errorMessage: null` housekeeping write — leaving a stale message is harmless, losing an already-selected download is not.

## Decisions

| # | Decision | Rationale |
|---|---|---|
| D1 | Transient escaped failures keep `awaiting_search` rather than `searching` | `awaiting_search` is what the scheduler and backlog retries pick up; `searching` is only revisited by stuck-request recovery after the 24 h threshold, which would delay the retry by hours. |
| D2 | The processor rethrows after a transient failure | The job queue must still see the job as failed for its own attempts/metrics. Only the *request status* decision changes. |
| D3 | `ENOTFOUND` needs resolution context to count as transient | See §1. Keeps "cannot be retried forever" and "host might come back" apart. |
| D4 | `classifySearchOutcome` is not a request status | Mapping failures to lifecycle is the processor's job; the HTTP routes must not mutate request state. |
| D5 | Both HTTP routes report failures, neither throws for a degraded search | Admins must be able to see partial results from a degraded search. HTTP 500 is reserved for an exception escaping the route. |
| D6 | **Deferred:** admin UI still hides `errorMessage` on non-`failed` statuses | `RecentRequestsTable.tsx:702` renders `errorMessage` only for `failed`/`warn`, and `RequestCard.tsx:216` gates its error disclosure on `isFailed` (`status === 'failed'`). A transient failure now persists a reason against an `awaiting_search` request that the UI does not show. Widening either gate changes what end users see, and `awaiting_search` requests are numerous by design, so a naive widening would spam red text across the normal backlog. Left deliberately not widened: it needs its own design (severity styling, a "recent issues" affordance, and whether users or only admins see it) and is out of scope for a zero-behaviour-change refactor. Tracked as the follow-up action of this change. |

## Validation Plan
- Unit: `tests/utils/search-error-classification.test.ts` (transient, terminal, `ENOTFOUND` judgement, `cause` chains, gateway statuses).
- Processor: `tests/processors/search-indexers.processor.test.ts` (transient stays `awaiting_search`; terminal marks `failed`; `errorMessage` never blank; guarded writes cannot lose a selected download; clean/degraded/failed message shapes).
- Service boundary: `tests/integrations/prowlarr.service.failures.test.ts` (throw vs empty; `erroredQueries` accounting) and `tests/integrations/prowlarr.service.test.ts`.
- Routes: `tests/api/audiobooks-search.routes.test.ts`, `tests/api/requests-actions.routes.test.ts` (clean / degraded / failed messages from both surfaces).
