# Specification: Search Failure Classification

## ADDED Requirements

### Requirement: Transient Search Failures Keep Requests Retryable
The search-indexers processor MUST NOT mark a request `failed` when the escaped failure is attributable to a dependency being unreachable or slow; it MUST leave the request in `awaiting_search` so a later search pass retries it.

#### Scenario: Request survives a search timeout
- **GIVEN** a request being searched by `processSearchIndexers`
- **WHEN** the processor's search path throws `timeout of 60000ms exceeded`
- **THEN** the request status MUST remain `awaiting_search`
- **AND** the request's `errorMessage` MUST be `timeout of 60000ms exceeded`
- **AND** `lastSearchAt` MUST be updated
- **AND** the failure MUST be logged at `warn` level, not `error`
- **AND** the original error MUST still be rethrown so the job queue records the failed attempt.

#### Scenario: Request survives a wrapped connection failure
- **GIVEN** an error whose `cause` chain carries `ECONNREFUSED`, `ECONNRESET`, `EAI_AGAIN`, an `UND_ERR_*_TIMEOUT` code, or an HTTP 502/503/504 response status
- **WHEN** `isTransientSearchFailure` classifies it
- **THEN** it MUST be classified `transient`.

#### Scenario: Bare ENOTFOUND is not treated as transient
- **GIVEN** an `ENOTFOUND` failure whose message names no network target and shows no connect or name-resolution verb
- **WHEN** `isTransientSearchFailure` classifies it
- **THEN** it MUST be classified terminal, because a logically broken request must not stay in the retry queue forever.

### Requirement: Terminal Search Failures Mark Requests Failed
The processor MUST mark a request `failed` when the escaped failure cannot be attributed to dependency reachability.

#### Scenario: Authentication rejection fails the request
- **GIVEN** a request whose search throws `Prowlarr API key rejected (401)`
- **WHEN** the processor's outer catch handles it
- **THEN** the request status MUST be `failed`
- **AND** the request's `errorMessage` MUST be the error's message.

#### Scenario: Status write cannot mask the original failure
- **GIVEN** the persisted status write itself throws
- **WHEN** the processor's outer catch handles the original failure
- **THEN** the write failure MUST be logged and the ORIGINAL error MUST still be rethrown.

### Requirement: Persisted Search Messages Are Never Blank Or Truncated
Every message the search path persists or returns MUST be built through `describeError` and `joinErrorDetail`.

#### Scenario: Message-less error still yields a description
- **GIVEN** a group search that throws an `Error` with an empty message, a non-`Error` value, or `null`
- **WHEN** the failure reason is recorded
- **THEN** the reason MUST be `Unknown error` and MUST NOT be blank.

#### Scenario: Composed message has no dangling separator
- **GIVEN** a message prefix composed with an empty or whitespace-only detail
- **WHEN** `joinErrorDetail` builds the message
- **THEN** the result MUST be the trimmed prefix alone, with no trailing `: `.

### Requirement: Indexer Group Failures Are Distinguishable From Zero Hits
A multi-group search MUST report how many groups and query variations failed alongside its results, so a request is never reported as having found nothing when nothing answered.

#### Scenario: All groups error
- **GIVEN** two indexer groups and both `searchWithVariations` calls reject with `connect ECONNREFUSED 127.0.0.1:9696`
- **WHEN** `runGroupedSearch` completes and `classifySearchOutcome` classifies it
- **THEN** the outcome MUST be `failed` with `erroredGroups` 2 of `totalGroups` 2
- **AND** `describeSearchFailure` MUST return `Prowlarr search failed (2/2 groups errored): connect ECONNREFUSED 127.0.0.1:9696`.

#### Scenario: Genuine zero hits keep the plain message
- **GIVEN** a search in which every group answered and no query variation failed
- **WHEN** the caller reports the empty result set
- **THEN** `describeSearchFailure` MUST return `null`
- **AND** the message MUST be `No torrents/nzbs found`.

#### Scenario: Blocklist exhaustion keeps precedence
- **GIVEN** candidates returned by Prowlarr that are all removed by the blocklist while a group also errored
- **WHEN** the processor records the outcome
- **THEN** the blocklist-exhaustion message MUST be used with the group-outage tally appended to it.

### Requirement: Partial Query Failures Are Reported As Degraded
When some query variations fail but others answer, the outcome MUST be classified `degraded` and MUST state the failing and attempted variation counts plus the first failure reason.

#### Scenario: Degraded search that answered nothing
- **GIVEN** one indexer group whose search reports 1 of 2 query variations failed with `timeout of 60000ms exceeded`
- **WHEN** the caller reports the empty result set
- **THEN** the message MUST be `Prowlarr search degraded (1/2 query variations failed): timeout of 60000ms exceeded`
- **AND** the message MUST NOT be `No torrents/nzbs found`.

#### Scenario: Degraded search that returned results
- **GIVEN** a search that returned results while one group or query variation failed
- **WHEN** the caller reports its results
- **THEN** the message MUST carry the degradation tally `(degraded: <failed>/<total> …)`
- **AND** the results MUST still be returned to the caller.

### Requirement: All Search Callers Report The Same Diagnosis
The background search processor and both interactive HTTP search routes MUST obtain their grouping, tolerance and wording from `runGroupedSearch`, `describeSearchFailure` and `describeSearchDegradation` rather than maintaining their own loops.

#### Scenario: Same outage seen from either surface
- **GIVEN** Prowlarr refusing every connection for two configured indexer groups
- **WHEN** an admin calls `POST /api/audiobooks/search-torrents` or `POST /api/requests/{id}/interactive-search`
- **THEN** both responses MUST report the same `Prowlarr search failed (2/2 groups errored): …` diagnosis
- **AND** neither MAY respond with `No torrents/nzbs found`.

#### Scenario: A degraded search is still served to the user
- **GIVEN** a group search that partially failed but returned results
- **WHEN** either interactive route responds
- **THEN** the response MUST return HTTP 200 with those results and a degradation tally
- **AND** the route MUST NOT respond HTTP 500.
