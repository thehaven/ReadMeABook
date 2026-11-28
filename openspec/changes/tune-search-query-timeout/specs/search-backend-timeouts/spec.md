# Spec Delta

## Purpose

Defines the timeout budget for search backend API queries so slow upstream responses can complete without being discarded before ranking, while keeping unrelated client and feed timeouts isolated.

## ADDED Requirements

### Requirement: Search query timeout budget
The system SHALL allow Prowlarr search API queries up to 180000ms before treating them as timed out.

#### Scenario: Slow search query completes
- **WHEN** a Prowlarr search API query responds after 120000ms but before 180000ms
- **THEN** the system SHALL continue processing the response instead of reporting a query timeout

#### Scenario: Search query exceeds budget
- **WHEN** a Prowlarr search API query does not respond within 180000ms
- **THEN** the system SHALL report a query timeout

### Requirement: Timeout budgets stay separate
The system SHALL keep the search query timeout independent from download-client API, torrent download, redirect-fetch, and RSS feed timeouts.

#### Scenario: Search timeout changes
- **WHEN** the search query timeout is set to 180000ms
- **THEN** download-client API and RSS feed timeouts SHALL remain at their existing budgets
