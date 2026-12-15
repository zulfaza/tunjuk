/**
 * The T3 Code composer context shapes this extension writes to the clipboard, copied as plain
 * types from t3code (`packages/contracts/src/composerContext.ts`,
 * `packages/contracts/src/composerContextClipboard.ts`) and the builders that fill them
 * (`apps/web/src/lib/composerContextRecords.ts`, `packages/shared/src/composerContextReferences.ts`).
 * Keep the limits and formats in step with those files: T3 drops a record that fails its schema.
 */

import {
  PAGE_TITLE_MAX_CHARS,
  PAGE_URL_MAX_CHARS,
  normalizeElementDetails,
  splitsSurrogatePair,
  truncateString,
  type AnnotationDraft,
  type ElementContextDetails,
} from "../annotation.ts";

const LABEL_MAX_CHARS = 200;
const PREVIEW_LABEL_MAX_CHARS = 48;
const COMMENT_MAX_CHARS = 8_000;
const ELEMENTS_MAX = 50;
const RECORDS_MAX = 200;
const CONTEXT_ID_PATTERN = /^[a-z0-9_-]{1,128}$/i;
const TRUNCATION_MARKER = "\n… truncated …";

const KIND = "preview-annotation";

/** Any non-empty id passes; T3 does not check it for preview annotations. */
export const CLIPBOARD_SOURCE_ENVIRONMENT_ID = "web-annotate-extension";

export interface PreviewAnnotationContextRecord {
  readonly version: 1;
  readonly contextId: string;
  readonly label: string;
  readonly kind: typeof KIND;
  readonly annotationId: string;
  readonly pageUrl: string;
  readonly pageTitle: string | null;
  readonly comment: string;
  readonly targetSummary: string;
  readonly styleChanges: ReadonlyArray<string>;
  readonly elements?: ReadonlyArray<ElementContextDetails>;
  readonly elementIds?: ReadonlyArray<string>;
  readonly regionCount?: number;
}

export interface ComposerContextClipboardFragment {
  readonly version: 1;
  readonly source: { readonly environmentId: string };
  readonly records: ReadonlyArray<PreviewAnnotationContextRecord>;
}

export interface AnnotationClipboard {
  readonly text: string;
  readonly html: (imageHtml: string) => string;
}

function clampContextText(value: string, max: number): string {
  if (value.length <= max) return value;
  const end = Math.max(0, max - TRUNCATION_MARKER.length);
  return `${value.slice(0, splitsSurrogatePair(value, end) ? end - 1 : end)}${TRUNCATION_MARKER}`;
}

// Same rules as T3's `toComposerContextId`: a valid id is kept, any other is slugged and hashed.
function fnv1a64(value: string): string {
  let forward = 0x811c9dc5;
  let reverse = 0x9dc5811c;
  for (let index = 0; index < value.length; index += 1) {
    forward ^= value.charCodeAt(index);
    forward = Math.imul(forward, 0x01000193) >>> 0;
    reverse ^= value.charCodeAt(value.length - 1 - index);
    reverse = Math.imul(reverse, 0x01000193) >>> 0;
  }
  return `${forward.toString(16).padStart(8, "0")}${reverse.toString(16).padStart(8, "0")}`;
}

function previewAnnotationContextId(annotationId: string): string {
  const producerId = `${KIND}_${annotationId}`;
  if (CONTEXT_ID_PATTERN.test(producerId)) return producerId;
  const slug = producerId
    .replace(/[^a-z0-9_-]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `${slug || "ctx"}-${fnv1a64(producerId)}`;
}

/** Cuts to whole code points; T3 also respects grapheme clusters, which only changes the cut. */
function cutToUnits(value: string, maxUnits: number): string {
  let units = 0;
  let result = "";
  for (const character of value) {
    if (units + character.length > maxUnits) break;
    units += character.length;
    result += character;
  }
  return result.trimEnd();
}

function sanitizeLabel(label: string): string {
  const normalized = label
    .replace(/[[\]\\\r\n]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cutToUnits(normalized, LABEL_MAX_CHARS) || KIND;
}

function previewAnnotationLabel(draft: AnnotationDraft): string {
  const label = previewAnnotationLabelText(draft);
  // The chip shows the same number as the pin on the page and the badge in the screenshot.
  return draft.marker === null ? label : `${draft.marker}. ${label}`;
}

function previewAnnotationLabelText(draft: AnnotationDraft): string {
  const comment = draft.comment.trim().replace(/\s+/g, " ");
  if (comment) {
    if (comment.length <= PREVIEW_LABEL_MAX_CHARS) return comment;
    return `${cutToUnits(comment, PREVIEW_LABEL_MAX_CHARS - 1)}…`;
  }
  return draft.pageTitle?.trim() || "Preview annotation";
}

// Stored in the record and read by the agent, so it stays English.
function targetSummary(elementCount: number, regionCount: number): string {
  const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
  const parts: string[] = [];
  if (elementCount > 0) parts.push(plural(elementCount, "selected element"));
  if (regionCount > 0) parts.push(plural(regionCount, "marked region"));
  return parts.join(", ");
}

export function previewAnnotationContextRecord(
  draft: AnnotationDraft,
): PreviewAnnotationContextRecord {
  const targets = draft.elements.flatMap((target) => {
    const details = normalizeElementDetails(target.details);
    return details ? [{ id: target.id, details }] : [];
  });
  const kept = targets.slice(0, ELEMENTS_MAX);
  const pageTitle = draft.pageTitle?.trim() || null;
  return {
    version: 1,
    contextId: previewAnnotationContextId(draft.id),
    kind: KIND,
    label: sanitizeLabel(previewAnnotationLabel(draft)),
    annotationId: draft.id,
    pageUrl: truncateString(draft.pageUrl, PAGE_URL_MAX_CHARS),
    pageTitle: pageTitle === null ? null : truncateString(pageTitle, PAGE_TITLE_MAX_CHARS),
    comment: clampContextText(draft.comment.trim(), COMMENT_MAX_CHARS),
    targetSummary: targetSummary(draft.elements.length, draft.regionCount),
    styleChanges: [],
    ...(kept.length > 0
      ? {
          elements: kept.map((target) => target.details),
          elementIds: kept.map((target) => target.id),
        }
      : {}),
    ...(draft.regionCount > 0 ? { regionCount: draft.regionCount } : {}),
  };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * The text/plain references (one line each) and the text/html carrier for the annotations. T3
 * keeps only records whose reference link is in text/plain, and reads the fragment from the
 * `data-t3-context-fragment` attribute (see `encodeComposerContextClipboardHtml`).
 */
export function buildAnnotationClipboard(
  drafts: ReadonlyArray<AnnotationDraft>,
): AnnotationClipboard {
  const records = drafts.slice(0, RECORDS_MAX).map(previewAnnotationContextRecord);
  const text = records
    .map((record) => `[${record.label}](t3-context://v1/${KIND}/${record.contextId})`)
    .join("\n");
  const fragment: ComposerContextClipboardFragment = {
    version: 1,
    source: { environmentId: CLIPBOARD_SOURCE_ENVIRONMENT_ID },
    records,
  };
  const encoded = encodeURIComponent(JSON.stringify(fragment));
  return {
    text,
    html: (imageHtml) =>
      // No <a>: T3 would try to restore it as a second Markdown link (`restorePastedMarkdownLinks`).
      `<div data-t3-context-fragment="${encoded}"><pre>${escapeHtml(text)}</pre>${imageHtml}</div>`,
  };
}
