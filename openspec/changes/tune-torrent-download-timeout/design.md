# Design

## Context

`DOWNLOAD_CLIENT_TIMEOUT = 60000` is currently used for both LAN download-client/RSS calls and external Prowlarr torrent-file fetches. Post-deploy logs showed two download jobs timing out on the external fetch/redirect path after 60 seconds, then failing permanently after Bull retries. Live curl probes against the same Prowlarr URLs completed in about 3–4 seconds, so the ceiling was too tight for transient upstream latency rather than a normal upstream requirement. See `proposal.md` for motivation and `specs/torrent-download-timeouts/spec.md` for the behaviour contract.

## Goals / Non-Goals

**Goals:**

- Separate local and external timeout policies in one shared constants module.
- Apply the external policy uniformly to Transmission, qBittorrent, and Deluge, including redirect fetches.
- Preserve existing retry, ranking, matching, and request-status behaviour.
- Add enough diagnostics to identify the slow external leg in future incidents.

**Non-Goals:**

- Changing match thresholds, ranking scores, or torrent selection logic.
- Increasing Bull retry counts or changing terminal-failure classification.
- Adding runtime configuration, environment variables, or database settings.
- Deploying the change to the running container.

## Decisions

### Decision 1: Add `PROWLARR_DOWNLOAD_TIMEOUT = 180000`

Use a new shared constant for external Prowlarr `.torrent` acquisition and redirect fetches. Keep `DOWNLOAD_CLIENT_TIMEOUT = 60000` for LAN client API calls, version probes, and Prowlarr RSS reads.

Rationale: measured normal fetches were ~3 seconds; transient stalls exceeded 60 seconds. A 180-second ceiling aligns with the upstream project's 180-second Prowlarr timeout work and gives headroom without changing local failure detection.

Alternative rejected: raise the shared 60-second constant globally. This would make unhealthy LAN clients and RSS endpoints hang three times longer and blur failure diagnostics.

Alternative rejected: add an environment variable. The current change is a bounded reliability correction; runtime configuration adds deployment surface without evidence that operators need to tune it per host.

### Decision 2: Treat the fix as class-shaped

Update all three download-client integrations, not only Transmission: initial external fetch and redirect fetch in Transmission, qBittorrent, and Deluge.

Rationale: all three clients implement the same two-leg fetch shape; fixing only one would leave the same failure mode in the others.

### Decision 3: Keep failure semantics unchanged

A timeout still fails the job and leaves retry behaviour to Bull. The change only allows more time before declaring a timeout.

Rationale: transient upstream latency should not be mistaken for a permanent 60-second failure, but increasing retries or changing status classification could create duplicate downloads or weaken accuracy guarantees.

### Decision 4: Add leg-level timing context where practical

Log elapsed milliseconds and whether the failure occurred on the initial external fetch or redirect fetch.

Rationale: post-deploy diagnosis was forced to infer the failing leg from logs. Explicit stage context makes future timeouts actionable without exposing credentials.

## Risks / Trade-offs

- **[Risk] Worst-case single download path rises from 2 × 60s to 2 × 180s** → Mitigation: normal fetches measured ~3–4s; Bull retries remain unchanged; leg-level logs surface repeated slowness.
- **[Risk] A genuinely dead upstream URL takes longer to fail** → Mitigation: 180s remains bounded and matches the upstream project's chosen ceiling; health-check and RSS probes retain 60s detection.
- **[Risk] Uniform constant change could accidentally affect LAN calls** → Mitigation: contract tests assert external legs use 180000ms and LAN/RSS legs remain 60000ms.
- **[Risk] Logging could leak the API key embedded in Prowlarr URLs** → Mitigation: log only stage, elapsed time, status code, and sanitized error message; never log full URLs.

## Migration Plan

- Land the change on `bugfix/download-timeout-tuning`, with tests and static gates green.
- Merge into `fix/stability-and-scale` only after explicit approval.
- Deployment is a separate, explicitly approved step. Before deployment, take a verified `pg_dump` snapshot and tag the current image for rollback, following the existing `start.sh` procedure.
- Rollback is the previously tagged image plus the pre-deploy database snapshot only if schema or data correction is needed; this change has no schema impact.

## Open Questions

None.
