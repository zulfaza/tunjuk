/**
 * Messages between the extension's three scripts, as Effect schemas. Each receiver decodes what
 * it gets: the background trusts only its own content script, and the page world is
 * page-controlled.
 */

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const PngDataUrl = Schema.String.check(Schema.isStartingWith("data:image/png;base64,"));

// ---- content script ⇄ background (chrome.runtime) ----

export const CaptureRequest = Schema.Struct({
  type: Schema.Literal("web-annotate/capture-visible-tab"),
});

/** Saves a PNG to the Downloads folder, so an agent in a terminal can read it by its path. */
export const SaveScreenshotRequest = Schema.Struct({
  type: Schema.Literal("web-annotate/save-screenshot"),
  dataUrl: PngDataUrl,
});

/** Opens the options page; a content script cannot open it itself. */
export const OpenOptionsRequest = Schema.Struct({
  type: Schema.Literal("web-annotate/open-options"),
});

export const BackgroundRequest = Schema.Union([
  CaptureRequest,
  SaveScreenshotRequest,
  OpenOptionsRequest,
]);
export type BackgroundRequest = typeof BackgroundRequest.Type;

const Failure = Schema.Struct({ ok: Schema.Literal(false), error: Schema.String });

export const CaptureResponse = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), dataUrl: PngDataUrl }),
  Failure,
]);
export type CaptureResponse = typeof CaptureResponse.Type;

export const SaveScreenshotResponse = Schema.Union([
  /** `path` is the absolute path of the saved file. */
  Schema.Struct({ ok: Schema.Literal(true), path: Schema.NonEmptyString }),
  Failure,
]);
export type SaveScreenshotResponse = typeof SaveScreenshotResponse.Type;

export const OpenOptionsResponse = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true) }),
  Failure,
]);
export type OpenOptionsResponse = typeof OpenOptionsResponse.Type;

export const OPEN_OPTIONS_REQUEST: typeof OpenOptionsRequest.Type = {
  type: "web-annotate/open-options",
};

export const CAPTURE_REQUEST: typeof CaptureRequest.Type = {
  type: "web-annotate/capture-visible-tab",
};

export const decodeBackgroundRequest = Schema.decodeUnknownOption(BackgroundRequest);

/** A malformed reply becomes a failure, so callers handle one shape. */
const decodeOrFail =
  <A>(schema: Schema.Codec<A>, missing: string) =>
  (message: unknown): A | { readonly ok: false; readonly error: string } =>
    Option.getOrElse(Schema.decodeUnknownOption(schema)(message), () => ({
      ok: false as const,
      error: missing,
    }));

export const parseCaptureResponse = decodeOrFail(CaptureResponse, "No screenshot came back.");
export const parseOpenOptionsResponse = decodeOrFail(
  OpenOptionsResponse,
  "The settings page did not open.",
);
export const parseSaveScreenshotResponse = decodeOrFail(
  SaveScreenshotResponse,
  "The screenshot was not saved.",
);

// ---- content script ⇄ page world (DOM CustomEvents) ----

export { PAGE_REQUEST_EVENT, PAGE_RESPONSE_EVENT, PAGE_TARGET_ATTRIBUTE } from "./pageEvents.ts";

/** A field the page world left out (JSON drops `undefined`) decodes to null. */
const Nullable = <S extends Schema.Codec<unknown>>(schema: S) =>
  Schema.NullOr(schema).pipe(Schema.withDecodingDefaultType(Effect.succeed(null)));

const ElementContextSource = Schema.Struct({
  functionName: Nullable(Schema.String),
  fileName: Nullable(Schema.String),
  lineNumber: Nullable(Schema.Finite),
  columnNumber: Nullable(Schema.Finite),
});

/** What the page world sends back, as a JSON string in the event detail. */
export const PageElementContext = Schema.Struct({
  requestId: Schema.String,
  selector: Nullable(Schema.String),
  htmlPreview: Nullable(Schema.String),
  componentName: Nullable(Schema.String),
  styles: Nullable(Schema.String),
  source: Nullable(ElementContextSource),
});
export type PageElementContext = typeof PageElementContext.Type;

/** The page can dispatch this event itself, so the whole detail is decoded. */
export const parsePageElementContext = (detail: unknown): PageElementContext | null =>
  Option.getOrNull(Schema.decodeUnknownOption(Schema.fromJsonString(PageElementContext))(detail));
