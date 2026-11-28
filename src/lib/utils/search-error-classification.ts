/**
 * Component: Search Failure Classification
 * Documentation: documentation/phase3/prowlarr.md
 *
 * Decides whether a search failure that escaped a processor is TRANSIENT (the
 * dependency was unreachable; keep the request retryable) or TERMINAL (the
 * request can never succeed; mark it `failed`).
 *
 * Why this exists: `failed` is a dead end in the request lifecycle. Neither the
 * stuck-request recovery processor (`searching` / `processing` only) nor manual
 * backlog retries revisit it. Before this module the search-indexers processor
 * mapped *every* escaped exception to `failed`, so on 2026-11-27 seven requests
 * that had been queued for days were killed by one 60-second timeout each — a
 * dependency blip was treated as a permanent verdict.
 *
 * Scope note: this classifier is deliberately *not* applied to the "search
 * returned nothing / some groups errored" path. That path already leaves the
 * request in `awaiting_search`, so it is retryable by construction and needs a
 * message, not a status decision (see `describeSearchFailure` in
 * `@/lib/services/grouped-search.service`).
 */

/** How a search failure should affect the request's lifecycle. */
export type SearchFailureKind = 'transient' | 'terminal';

/**
 * Node / undici / axios error codes that mean "a dependency could not be
 * reached or did not answer in time". Matching on the structured code is
 * preferred because wrappers often lose the original wording.
 */
const TRANSIENT_ERROR_CODES = new Set([
  'ETIMEDOUT',
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EAI_AGAIN', // DNS resolver temporary failure — by definition not permanent
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

/** Gateway / upstream statuses: the proxy answered, the service behind it did not. */
const TRANSIENT_HTTP_STATUSES = new Set([502, 503, 504]);

/**
 * Message fragments that describe an unreachable or slow dependency. Kept
 * case-insensitive so the same rule works for `read ECONNRESET`,
 * `Read ECONNRESET`, `timeout of 60000ms exceeded` and
 * `Prowlarr request timed out after 120000ms`.
 */
const TRANSIENT_MESSAGE_PATTERNS: readonly RegExp[] = [
  /timeout/i,
  /\btimed out\b/i,
  /\bECONNREFUSED\b/i,
  /\bECONNRESET\b/i,
  /\bECONNABORTED\b/i,
  /\bEPIPE\b/i,
  /\bEHOSTUNREACH\b/i,
  /\bENETUNREACH\b/i,
  /\bEAI_AGAIN\b/i,
  /socket hang up/i,
  /network error/i,
];

/** Verbs that put a message firmly on the connect / name-resolution path. */
const RESOLUTION_VERB_PATTERN = /\b(getaddrinfo|connect|lookup|bind)\b/i;

/** A named network target: an IPv4/IPv6 endpoint (optionally :port), a URL, or a dotted hostname. */
const NETWORK_TARGET_PATTERN =
  /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?\b|\[[0-9a-f:]+\](?::\d{1,5})?\b|https?:\/\/\S+|\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.[a-z]{2,}\b/i;

/** How far up the `cause` chain to look before giving up. */
const MAX_CAUSE_DEPTH = 5;

function readErrorCode(node: unknown): string {
  const code = (node as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' ? code.toUpperCase() : typeof code === 'number' ? String(code) : '';
}

function readErrorMessage(node: unknown): string {
  if (node instanceof Error) return node.message ?? '';
  if (typeof node === 'string') return node;
  return '';
}

function readHttpStatus(node: unknown): number | undefined {
  const status = (node as { response?: { status?: unknown } } | null | undefined)?.response?.status;
  return typeof status === 'number' ? status : undefined;
}

/**
 * ENOTFOUND is the one ambiguous code, so it gets an explicit judgement call:
 *
 *  - `getaddrinfo ENOTFOUND prowlarr.lan` / `connect ENOTFOUND 10.0.0.7:9696`
 *    are name-resolution or connect failures against a target. The host may
 *    come back at any moment, so the request stays retryable.
 *  - A bare `ENOTFOUND` (or one attached to a message that names no target and
 *    shows no connect/DNS verb) cannot be attributed to reachability. Treating
 *    it as transient would keep a logically broken request in the retry queue
 *    forever, so it is terminal.
 */
function hasResolutionContext(haystack: string): boolean {
  return RESOLUTION_VERB_PATTERN.test(haystack) || NETWORK_TARGET_PATTERN.test(haystack);
}

function matchesTransientNode(node: unknown): boolean {
  const code = readErrorCode(node);
  const message = readErrorMessage(node);
  const haystack = code ? `${code} ${message}` : message;

  if (code && TRANSIENT_ERROR_CODES.has(code)) return true;

  const status = readHttpStatus(node);
  if (status !== undefined && TRANSIENT_HTTP_STATUSES.has(status)) return true;

  if (TRANSIENT_MESSAGE_PATTERNS.some((pattern) => pattern.test(message))) return true;

  if (code === 'ENOTFOUND' || /\bENOTFOUND\b/i.test(message)) return hasResolutionContext(haystack);

  return false;
}

/**
 * Returns `true` when the failure looks like a dependency being briefly
 * unavailable rather than a condition that will never resolve on its own.
 *
 * Inspects, for the error itself and every `cause` up to `MAX_CAUSE_DEPTH`:
 * structured error codes, HTTP gateway statuses, then the message text.
 */
export function isTransientSearchFailure(error: unknown): boolean {
  let node: unknown = error;

  for (let depth = 0; depth < MAX_CAUSE_DEPTH && node !== null && node !== undefined; depth++) {
    if (matchesTransientNode(node)) return true;
    node = (node as { cause?: unknown }).cause;
  }

  return false;
}

/** The lifecycle verdict for a search failure, for logging and status mapping. */
export function classifySearchFailure(error: unknown): SearchFailureKind {
  return isTransientSearchFailure(error) ? 'transient' : 'terminal';
}
