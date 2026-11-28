/**
 * Component: Grouped Indexer Search
 * Documentation: documentation/phase3/prowlarr.md
 *
 * ONE implementation of "search every indexer group, tolerate the groups that
 * throw, and report what actually happened".
 *
 * Before this module the loop existed three times — the search-indexers
 * processor and the two HTTP search routes — and the copies had drifted: the
 * processor counted failed groups and said so, while the routes swallowed the
 * service-boundary throw and answered admins with "No torrents/nzbs found",
 * which is precisely the confusion the FIX-1 service boundary was added to
 * remove. Classification now lives here, in one place:
 *
 *   clean    — nothing failed; zero hits are genuine zero hits
 *   degraded — some groups or query variations failed, but something answered
 *   failed   — every group failed: no search actually completed at all
 */

import type { SearchFilters, VariationSearchOutcome } from '../integrations/prowlarr.service';
import {
  getGroupDescription,
  groupIndexersByCategories,
  type IndexerConfig,
} from '../utils/indexer-grouping';
import { describeError, joinErrorDetail } from '../utils/error-message';
import type { TorrentResult } from '../utils/ranking-algorithm';
import { RMABLogger } from '../utils/logger';

const logger = RMABLogger.create('GroupedSearch');

/** The slice of `ProwlarrService` this module needs (structurally satisfied by it). */
export interface VariationSearchClient {
  searchWithVariations(
    title: string,
    author: string,
    filters?: SearchFilters
  ): Promise<VariationSearchOutcome>;
}

/**
 * What a full multi-group search actually produced.
 *
 * `totalQueries` / `erroredQueries` cover the groups that answered: a group that
 * failed outright is reported by `erroredGroups` instead, because the service
 * throws before it can report per-query counts for that group.
 */
export interface GroupedSearchOutcome {
  /** Combined, unranked results from every group that answered. */
  results: TorrentResult[];
  /** Indexer groups searched. */
  totalGroups: number;
  /** Groups where every query variation failed (the service threw). */
  erroredGroups: number;
  /** Query variations attempted across the groups that answered. */
  totalQueries: number;
  /** Query variations that failed across the groups that answered. */
  erroredQueries: number;
  /**
   * Why the first failure happened, normalised through `describeError` so it is
   * never blank. A whole-group failure takes precedence over a single failed
   * variation; `undefined` only when nothing failed.
   */
  firstErrorMessage?: string;
}

export interface GroupedSearchOptions {
  /** Minimum seeders per group (automatic search uses 1; interactive searches use none). */
  minSeeders?: number;
  /** Result cap per group. */
  maxResults?: number;
  /** Level for per-group progress lines. Defaults to 'debug' (interactive callers). */
  groupLogLevel?: 'debug' | 'info';
  /** Logger to write to, so the processor keeps its job-scoped jobEvent trail. */
  logger?: RMABLogger;
  /** Metadata attached to the summary line (e.g. `{ requestId }`). */
  logContext?: Record<string, unknown>;
}

/** How much of a search actually ran. Not a request status — see the module header. */
export type SearchOutcomeState = 'clean' | 'degraded' | 'failed';

/**
 * Searches every indexer group for a title/author pair.
 *
 * A group whose search throws does not abort the others; it is counted and its
 * reason kept, so the caller can tell "nothing exists" from "nothing answered".
 */
export async function runGroupedSearch(
  prowlarr: VariationSearchClient,
  title: string,
  author: string,
  indexersConfig: IndexerConfig[],
  options: GroupedSearchOptions = {}
): Promise<GroupedSearchOutcome> {
  const { minSeeders, maxResults = 100, groupLogLevel = 'debug', logContext } = options;
  const log = options.logger ?? logger;

  // Group indexers by their category configuration. This minimizes API calls
  // while ensuring each indexer only searches its configured categories.
  const { groups, skippedIndexers } = groupIndexersByCategories(indexersConfig);

  if (skippedIndexers.length > 0) {
    log.info(
      `Skipping ${skippedIndexers.length} indexer(s) with no audiobook categories: ` +
        `${skippedIndexers.map((indexer) => indexer.name).join(', ')}`
    );
  }

  log.info(
    `Searching ${indexersConfig.length - skippedIndexers.length} enabled indexers in ` +
      `${groups.length} group${groups.length > 1 ? 's' : ''}`,
    logContext
  );

  groups.forEach((group, index) => {
    log.debug(`Group ${index + 1}: ${getGroupDescription(group)}`);
  });

  const results: TorrentResult[] = [];
  let erroredGroups = 0;
  let totalQueries = 0;
  let erroredQueries = 0;
  let firstGroupError: string | undefined;
  let firstQueryError: string | undefined;

  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    const description = getGroupDescription(group);

    if (groupLogLevel === 'info') {
      log.info(`Searching group ${i + 1}/${groups.length}: ${description}`);
    } else {
      log.debug(`Searching group ${i + 1}/${groups.length}: ${description}`);
    }

    const filters: SearchFilters = {
      categories: group.categories,
      indexerIds: group.indexerIds,
      maxResults,
    };
    // Only torrents with at least 1 seeder, when the caller asked for it.
    // Interactive searches deliberately omit this so the user can pick.
    if (minSeeders !== undefined) {
      filters.minSeeders = minSeeders;
    }

    try {
      const outcome = await prowlarr.searchWithVariations(title, author, filters);

      results.push(...outcome.results);
      totalQueries += outcome.totalQueries;
      erroredQueries += outcome.erroredQueries;

      // The service already normalised these reasons (never blank); keep the
      // first one so a degraded search can name its cause.
      if (firstQueryError === undefined) {
        firstQueryError = outcome.queryErrors.find((reason) => reason.trim());
      }

      const partial = outcome.erroredQueries > 0 ? ` (${outcome.erroredQueries} query variation(s) failed)` : '';
      if (groupLogLevel === 'info') {
        log.info(`Group ${i + 1} returned ${outcome.results.length} results${partial}`);
      } else {
        log.debug(`Group ${i + 1} returned ${outcome.results.length} results${partial}`);
      }
    } catch (error) {
      // Continue with the other groups even if one fails — but never forget it.
      const reason = describeError(error);
      erroredGroups++;
      if (firstGroupError === undefined) {
        firstGroupError = reason;
      }
      log.error(`Group ${i + 1} search failed: ${reason}`);
    }
  }

  return {
    results,
    totalGroups: groups.length,
    erroredGroups,
    totalQueries,
    erroredQueries,
    // A whole-group failure is the stronger signal, so it wins over a single
    // failed variation when both happened.
    firstErrorMessage: firstGroupError ?? firstQueryError,
  };
}

/**
 * Classifies a completed search.
 *
 * `failed` means "no search group completed and nothing was returned": there is
 * no evidence about what exists out there. It is deliberately *not* a request
 * status; mapping failures to request status is the processor's job.
 */
export function classifySearchOutcome(outcome: GroupedSearchOutcome): SearchOutcomeState {
  if (outcome.erroredGroups > 0 && outcome.results.length === 0) return 'failed';
  if (outcome.erroredGroups > 0 || outcome.erroredQueries > 0) return 'degraded';
  return 'clean';
}

/**
 * The sentence describing why a search did not fully work, or `null` when it did.
 *
 * Wording is shared by every caller so an admin reads the same diagnosis whether
 * it came from the background processor or from clicking "Search" in the UI:
 *   `Prowlarr search failed (2/2 groups errored): connect ECONNREFUSED …`
 *   `Prowlarr search degraded (1/2 query variations failed): timeout of 60000ms exceeded`
 *
 * Callers stay free to append their own trailing sentence (the processor adds
 * "Will retry automatically."); no caller may report a plain zero-hits message
 * when this returns non-null.
 */
export function describeSearchFailure(outcome: GroupedSearchOutcome): string | null {
  if (outcome.erroredGroups > 0) {
    return joinErrorDetail(
      `Prowlarr search failed (${outcome.erroredGroups}/${outcome.totalGroups} groups errored)`,
      outcome.firstErrorMessage
    );
  }

  if (outcome.erroredQueries > 0) {
    return joinErrorDetail(
      `Prowlarr search degraded (${outcome.erroredQueries}/${outcome.totalQueries} query variations failed)`,
      outcome.firstErrorMessage
    );
  }

  return null;
}

/**
 * Compact tally appended to a message for a search that still produced results,
 * e.g. `Found 3 quality matches, selected best torrent (degraded: 1/2 groups errored)`.
 * Returns `null` when there is nothing to degrade the result.
 */
export function describeSearchDegradation(outcome: GroupedSearchOutcome): string | null {
  const parts: string[] = [];

  if (outcome.erroredGroups > 0) {
    parts.push(`${outcome.erroredGroups}/${outcome.totalGroups} groups errored`);
  }
  if (outcome.erroredQueries > 0) {
    parts.push(`${outcome.erroredQueries}/${outcome.totalQueries} query variations failed`);
  }

  return parts.length > 0 ? ` (degraded: ${parts.join(', ')})` : null;
}
