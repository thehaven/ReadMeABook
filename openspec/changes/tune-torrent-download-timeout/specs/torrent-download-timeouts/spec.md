# Spec Delta

## Purpose

This capability governs how long the system waits when acquiring torrent files from external indexers, separately from how long it waits on local download-client APIs.

## ADDED Requirements

### Requirement: External torrent acquisition has a dedicated timeout

The system SHALL allow up to 180000 milliseconds for each external torrent-file acquisition leg instead of reusing the 60000 millisecond local client timeout.

#### Scenario: Normal upstream latency completes

- **WHEN** an external torrent-file request completes within 180000 milliseconds
- **THEN** the download job SHALL proceed without timing out

#### Scenario: External acquisition exceeds its ceiling

- **WHEN** an external torrent-file request exceeds 180000 milliseconds
- **THEN** the download job SHALL fail at that leg without increasing the configured Bull retry count

### Requirement: Local download-client calls retain a shorter timeout

The system SHALL retain a 60000 millisecond timeout for local download-client API calls, version probes, and RSS feed reads.

#### Scenario: Local client is slow

- **WHEN** a local download-client API call exceeds 60000 milliseconds
- **THEN** the request SHALL time out under the existing failure handling

#### Scenario: RSS feed is slow

- **WHEN** an RSS feed read exceeds 60000 milliseconds
- **THEN** the RSS cycle SHALL record the timeout and continue with the next scheduled cycle

### Requirement: Timeout behaviour is uniform across supported download clients

All supported download clients SHALL apply the same timeout policy to their external torrent acquisition legs, including any redirect fetch.

#### Scenario: First external fetch needs more than 60 seconds

- **WHEN** any supported download client fetches a torrent file from an external URL and the fetch takes 90000 milliseconds
- **THEN** the fetch SHALL not fail solely because it exceeded 60000 milliseconds

#### Scenario: Redirect fetch needs more than 60 seconds

- **WHEN** any supported download client follows an external redirect and the redirected fetch takes 90000 milliseconds
- **THEN** the fetch SHALL not fail solely because it exceeded 60000 milliseconds

### Requirement: Diagnostics identify the slow acquisition leg

The system SHALL make timeout diagnostics distinguish the initial external fetch from the redirect fetch when practical.

#### Scenario: Redirect leg times out

- **WHEN** the redirected external fetch reaches its timeout
- **THEN** the resulting log context SHALL identify the external fetch stage and elapsed time

### Requirement: Match accuracy is unchanged

This timeout policy SHALL NOT alter torrent selection, ranking thresholds, quality matching, or request status classification beyond allowing transient latency to complete.

#### Scenario: A delayed torrent completes within the new ceiling

- **WHEN** an external torrent source responds after 90000 milliseconds
- **THEN** the selected torrent and its match metadata SHALL be identical to a response received in 3 seconds
