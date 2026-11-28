# Proposal

## Why

A single 60-second timeout currently covers both local download-client RPC calls and external Prowlarr `.torrent` fetches. After the 13ca984 deployment, two download jobs timed out during the external `.torrent` fetch/redirect path and were permanently failed after Bull retries. Live measurements against the same Prowlarr download URLs completed in roughly 3–4 seconds, so the 60-second ceiling is too tight for transient upstream latency rather than a normal requirement.

## What Changes

- Add `PROWLARR_DOWNLOAD_TIMEOUT = 180000` for external `.torrent` acquisition from Prowlarr and follow-on redirect targets.
- Keep `DOWNLOAD_CLIENT_TIMEOUT = 60000` for LAN download-client APIs, version probes, and Prowlarr RSS reads.
- Apply the new timeout uniformly to the external fetch legs in Transmission, qBittorrent, and Deluge: initial Prowlarr fetch and redirect fetch in each client.
- Add leg-level timing/error context where practical so future failures identify whether the first fetch or the redirect fetch timed out.
- Add contract tests asserting that external fetch legs use the new timeout and that LAN client configuration remains at 60 seconds.
- No matching thresholds, scoring rules, request statuses, database schema, or API contracts change.

## Capabilities

### New Capabilities

- `torrent-download-timeouts`: defines distinct timeout expectations for external torrent-file acquisition and local download-client API calls, including retry-preserving behaviour on transient upstream latency.

### Modified Capabilities

None. The repository has no existing `openspec/specs` capability inventory, and this change introduces the first durable specification for this behaviour.

## Impact

- `src/lib/constants/download-timeouts.ts`
- `src/lib/integrations/transmission.service.ts`
- `src/lib/integrations/qbittorrent.service.ts`
- `src/lib/integrations/deluge.service.ts`
- Integration tests for the three download clients
- Runtime behaviour: transient upstream latency up to 180 seconds per external fetch leg can complete instead of failing the download job; normal latency remains measured in seconds and match accuracy is unchanged.
- Deployment is not part of this change and requires separate explicit approval.
