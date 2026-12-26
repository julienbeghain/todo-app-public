// How much is kept and shown: of a Trace, and of an answer that lists Occurrences. Plain numbers, shared by the store and the tool descriptions.

/** The longest gap between two calls of one Claude client in one Trace: a longer one starts a new Trace. */
export const TRACE_GAP_MINUTES = 30;

/** The most calls of its Trace an Activity entry shows: the latest ones up to the call that made the change. */
export const TRACE_CALLS_PER_ENTRY = 20;

/** The most Trace calls one find_activity answer shows across all its entries. */
export const TRACE_CALLS_PER_RESULT = 200;

/** The most of one input or result a Trace keeps whole, in bytes. */
export const TRACE_VALUE_LIMIT = 16 * 1024;

/** The preview a Trace keeps of a larger value, in bytes. */
export const TRACE_PREVIEW = 2 * 1024;

/** The most Occurrences one find_todos answer shows; the answer says how many more it left out. */
export const OCCURRENCES_PER_ANSWER = 200;

/** How far past `from` a range with no end reads, in years. */
export const OPEN_RANGE_YEARS = 10;
