/**
 * The annotation data the overlay collects and every output reads. The limits are T3 Code's
 * contract limits (see `outputs/t3Context.ts`); all outputs use them, so a prompt stays a
 * sensible size too.
 */

export const PAGE_URL_MAX_CHARS = 2_048;
export const PAGE_TITLE_MAX_CHARS = 2_048;
const SHORT_STRING_MAX_CHARS = 2_048;
const TAG_NAME_MAX_CHARS = 255;
// T3 clamps these below the 8,000-character contract limit before it stores them.
const HTML_PREVIEW_MAX_CHARS = 4_000;
const STYLES_MAX_CHARS = 4_000;

export interface ElementContextSource {
  readonly functionName: string | null;
  readonly fileName: string | null;
  readonly lineNumber: number | null;
  readonly columnNumber: number | null;
}

export interface ElementContextDetails {
  readonly pageUrl: string;
  readonly pageTitle: string | null;
  readonly tagName: string;
  readonly selector: string | null;
  readonly htmlPreview: string;
  readonly componentName: string | null;
  readonly source: ElementContextSource | null;
  readonly styles: string;
}

/** One annotation as the overlay collected it: the input of every output. */
export interface AnnotationDraft {
  readonly id: string;
  readonly pageUrl: string;
  readonly pageTitle: string | null;
  readonly comment: string;
  readonly elements: ReadonlyArray<{
    readonly id: string;
    readonly details: ElementContextDetails;
  }>;
  readonly regionCount: number;
  /** The annotation's number on the page and in the screenshot; null when it is the only one. */
  readonly marker: number | null;
}

export function splitsSurrogatePair(value: string, index: number): boolean {
  const before = value.charCodeAt(index - 1);
  return before >= 0xd800 && before <= 0xdbff;
}

export function truncateString(value: string, limit: number): string {
  if (value.length <= limit) return value;
  const cut = Math.max(0, limit - 1);
  return `${value.slice(0, splitsSurrogatePair(value, cut) ? cut - 1 : cut)}…`;
}

export function clampOptionalShortString(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? truncateString(trimmed, SHORT_STRING_MAX_CHARS) : null;
}

function normalizeNonNegativeInt(value: number | null): number | null {
  return value !== null && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function normalizeText(value: string): string {
  return value.replace(/\r\n/g, "\n").replace(/^\n+|\n+$/g, "");
}

/** Clamps every field to the contract, the same as T3's `normalizeElementContextSelection`. */
export function normalizeElementDetails(raw: ElementContextDetails): ElementContextDetails | null {
  const pageUrl = raw.pageUrl.trim();
  const tagName = raw.tagName.trim().toLowerCase();
  if (pageUrl.length === 0 || tagName.length === 0) return null;
  const pageTitle = raw.pageTitle?.trim() || null;
  return {
    pageUrl: truncateString(pageUrl, PAGE_URL_MAX_CHARS),
    pageTitle: pageTitle === null ? null : truncateString(pageTitle, PAGE_TITLE_MAX_CHARS),
    tagName: truncateString(tagName, TAG_NAME_MAX_CHARS),
    selector: clampOptionalShortString(raw.selector),
    htmlPreview: truncateString(normalizeText(raw.htmlPreview), HTML_PREVIEW_MAX_CHARS),
    componentName: clampOptionalShortString(raw.componentName),
    source: raw.source
      ? {
          functionName: clampOptionalShortString(raw.source.functionName),
          fileName: clampOptionalShortString(raw.source.fileName),
          lineNumber: normalizeNonNegativeInt(raw.source.lineNumber),
          columnNumber: normalizeNonNegativeInt(raw.source.columnNumber),
        }
      : null,
    styles: truncateString(normalizeText(raw.styles), STYLES_MAX_CHARS),
  };
}
