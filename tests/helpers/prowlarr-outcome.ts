/**
 * Component: Prowlarr Variation Outcome Test Helper
 * Documentation: documentation/testing.md
 *
 * Builds the `VariationSearchOutcome` shape `ProwlarrService.searchWithVariations`
 * returns, so tests can describe a group's outcome in terms of the results it
 * produced plus how many of its query variations failed:
 *
 *   variations([a, b])                                  — clean search
 *   variations([], { totalQueries: 3, erroredQueries: 1 }) — DEGRADED: one
 *                                                          variation failed
 *
 * A group that failed outright is not expressed here at all — that is
 * `mockRejectedValue`, which is what the service throws when every variation fails.
 */

export interface VariationOutcomeOverrides {
  totalQueries?: number;
  erroredQueries?: number;
  queryErrors?: string[];
}

export const variations = (
  results: unknown[],
  overrides: VariationOutcomeOverrides = {}
): {
  results: unknown[];
  totalQueries: number;
  erroredQueries: number;
  queryErrors: string[];
} => {
  const erroredQueries = overrides.erroredQueries ?? 0;

  return {
    results,
    // Default to the two variations a plain "title author" / "title" pair makes.
    totalQueries: overrides.totalQueries ?? Math.max(2, erroredQueries),
    erroredQueries,
    queryErrors: overrides.queryErrors ?? (erroredQueries > 0 ? ['timeout of 60000ms exceeded'] : []),
  };
};
