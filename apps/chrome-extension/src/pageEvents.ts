/**
 * The DOM event names the content script and the page world share. Kept apart from
 * `protocol.ts`, so the script that runs in the page's own world does not bundle Effect.
 */

/** The content script marks the target with this attribute; its value is the request id. */
export const PAGE_TARGET_ATTRIBUTE = "data-web-annotate-target";
export const PAGE_REQUEST_EVENT = "web-annotate:element-context-request";
export const PAGE_RESPONSE_EVENT = "web-annotate:element-context-response";
