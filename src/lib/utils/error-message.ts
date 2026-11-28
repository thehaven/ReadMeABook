/**
 * Component: Error Message Normalisation
 * Documentation: documentation/phase3/prowlarr.md
 *
 * ONE place that turns an unknown throw reason into text we persist or show.
 *
 * Two rules this exists to enforce, both raised in review of the FIX-1 search
 * work:
 *  1. A persisted `Request.errorMessage` is never blank — a blank message is
 *     indistinguishable from "nothing happened" in the admin UI.
 *  2. A composed message never ends with a dangling ': ' when the detail it was
 *     wrapping is empty (`Failed to search Prowlarr: ` told an admin nothing).
 *
 * Every message-building site in the search path must go through these two
 * helpers rather than re-implementing `error instanceof Error ? ... : ...`.
 */

/** Stand-in text used whenever nothing usable can be extracted from a throw reason. */
export const UNKNOWN_ERROR = 'Unknown error';

/**
 * Extracts a human-readable message from an unknown throw reason.
 *
 * Anything that is not an `Error` with a non-blank `message` — strings, plain
 * objects, null/undefined — collapses to `UNKNOWN_ERROR`, so the return value is
 * always a non-empty string. Non-Error throws are pinned to `UNKNOWN_ERROR`
 * (rather than their string form) because that is the contract the search
 * service boundary and its tests already established: the message we persist is
 * a description, not a verbatim echo of an arbitrary throw value.
 */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    const message = error.message?.trim();
    if (message) return message;
  }

  return UNKNOWN_ERROR;
}

/**
 * Composes "prefix: detail" without ever leaving a dangling separator.
 *
 * `joinErrorDetail('Prowlarr search failed (2/2 groups errored)', undefined)`
 * returns the prefix alone — no trailing ': '.
 */
export function joinErrorDetail(prefix: string, detail?: string | null): string {
  const trimmedPrefix = prefix.trim();
  const trimmedDetail = detail?.trim();

  return trimmedDetail ? `${trimmedPrefix}: ${trimmedDetail}` : trimmedPrefix;
}
