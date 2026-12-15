/**
 * Screenshots for the overlay: one crop of the visible tab per annotation, taken when the
 * annotation is saved (so annotations in different scroll positions all get one), and one PNG
 * that stacks the crops at copy time, because a clipboard item holds a single image.
 * Each step is an Effect that fails with a {@link ScreenshotError}; the overlay runs them.
 */

import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

import {
  CAPTURE_REQUEST,
  parseCaptureResponse,
  parseSaveScreenshotResponse,
  type SaveScreenshotRequest,
} from "./protocol.ts";

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export class ScreenshotError extends Data.TaggedError("ScreenshotError")<{
  readonly message: string;
}> {}

const reasonOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

/** Runs a DOM or extension promise; its rejection becomes a {@link ScreenshotError}. */
const attempt = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => new ScreenshotError({ message: reasonOf(cause) }),
  });

/** A crop and the device pixels per CSS pixel it was taken at. */
export type Shot =
  | { readonly kind: "captured"; readonly image: ImageBitmap; readonly scale: number }
  | { readonly kind: "failed"; readonly reason: string };

// Same square badge as the pins on the page and the numbers in the panel.
const STACK_GAP_CSS_PX = 12;
const BADGE_SIZE_CSS_PX = 22;
const STACK_BACKGROUND = "#1b1b1e";
const BADGE_FILL = "#c9c9ce";
const BADGE_INK = "#18181b";

function dataUrlToBlob(dataUrl: string, type: string): Blob {
  const binary = atob(dataUrl.slice(dataUrl.indexOf(",") + 1));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type });
}

const captureVisibleTab = Effect.gen(function* () {
  const response = parseCaptureResponse(
    yield* attempt(() => chrome.runtime.sendMessage(CAPTURE_REQUEST)),
  );
  if (!response.ok) return yield* new ScreenshotError({ message: response.error });
  const blob = dataUrlToBlob(response.dataUrl, "image/png");
  return yield* attempt(() => createImageBitmap(blob));
});

/** Crops `crop` (CSS pixels, already inside the viewport) out of a capture of the whole tab. */
const cropCapture = (capture: ImageBitmap, crop: Rect) => {
  // The capture's own width gives the scale, so page zoom and display density both count.
  const scale = capture.width / window.innerWidth;
  const sx = Math.round(crop.x * scale);
  const sy = Math.round(crop.y * scale);
  const width = Math.max(1, Math.min(capture.width - sx, Math.round(crop.width * scale)));
  const height = Math.max(1, Math.min(capture.height - sy, Math.round(crop.height * scale)));
  return attempt(() => createImageBitmap(capture, sx, sy, width, height)).pipe(
    Effect.map((image): Shot => ({ kind: "captured", image, scale })),
  );
};

/** Captures the visible tab and crops it. Never fails: a failure is a `failed` shot. */
export const captureCrop = (crop: Rect | null): Effect.Effect<Shot> =>
  crop === null
    ? Effect.succeed({ kind: "failed", reason: "The selection is outside the visible page." })
    : Effect.acquireUseRelease(
        captureVisibleTab,
        (capture) => cropCapture(capture, crop),
        (capture) => Effect.sync(() => capture.close()),
      ).pipe(
        Effect.catchTag("ScreenshotError", ({ message }) =>
          Effect.succeed<Shot>({ kind: "failed", reason: message }),
        ),
      );

function drawBadge(context: OffscreenCanvasRenderingContext2D, scale: number, marker: number) {
  const size = BADGE_SIZE_CSS_PX * scale;
  const label = String(marker);
  context.font = `600 ${13 * scale}px ui-sans-serif, system-ui, sans-serif`;
  const width = Math.max(size, context.measureText(label).width + 12 * scale);
  context.fillStyle = BADGE_FILL;
  context.fillRect(0, 0, width, size);
  context.fillStyle = BADGE_INK;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(label, width / 2, size / 2 + scale);
}

/** A blob URL of the crop for the panel's thumbnail; null when the capture failed. */
export const shotObjectUrl = (shot: Shot): Effect.Effect<string | null> => {
  if (shot.kind === "failed") return Effect.succeed(null);
  const canvas = new OffscreenCanvas(shot.image.width, shot.image.height);
  const context = canvas.getContext("2d");
  if (context === null) return Effect.succeed(null);
  context.drawImage(shot.image, 0, 0);
  return attempt(() => canvas.convertToBlob({ type: "image/png" })).pipe(
    Effect.map((blob) => URL.createObjectURL(blob)),
    Effect.orElseSucceed(() => null),
  );
};

const blobToDataUrl = (blob: Blob) =>
  Effect.callback<string, ScreenshotError>((resume) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      resume(
        typeof result === "string"
          ? Effect.succeed(result)
          : Effect.fail(new ScreenshotError({ message: "The image could not be read." })),
      );
    };
    reader.onerror = () =>
      resume(Effect.fail(new ScreenshotError({ message: reasonOf(reader.error) })));
    reader.readAsDataURL(blob);
    return Effect.sync(() => reader.abort());
  });

/**
 * Saves the PNG under Downloads (the background owns `chrome.downloads`) and gives its absolute
 * path, for agents that read the screenshot from disk.
 */
export const saveScreenshot = Effect.fn("saveScreenshot")(function* (png: Blob) {
  const request: typeof SaveScreenshotRequest.Type = {
    type: "web-annotate/save-screenshot",
    dataUrl: yield* blobToDataUrl(png),
  };
  const response = parseSaveScreenshotResponse(
    yield* attempt(() => chrome.runtime.sendMessage(request)),
  );
  if (!response.ok) return yield* new ScreenshotError({ message: response.error });
  return response.path;
});

/**
 * One PNG for the clipboard. A single annotation is its crop as it is. Several are stacked top
 * to bottom, each with its number in a badge, so the image matches the numbered chips. Failed
 * crops are left out; with none left, it fails with the first reason.
 */
export function composeShots(
  shots: ReadonlyArray<{ readonly marker: number | null; readonly shot: Shot }>,
): Effect.Effect<Blob, ScreenshotError> {
  const captured = shots.flatMap(({ marker, shot }) =>
    shot.kind === "captured" ? [{ marker, image: shot.image, scale: shot.scale }] : [],
  );
  const first = captured[0];
  if (first === undefined) {
    const failure = shots.find((entry) => entry.shot.kind === "failed")?.shot;
    return Effect.fail(
      new ScreenshotError({
        message: failure?.kind === "failed" ? failure.reason : "No screenshot was taken.",
      }),
    );
  }
  const scale = Math.max(...captured.map((entry) => entry.scale));
  const gap = Math.round(STACK_GAP_CSS_PX * scale);
  const width = Math.max(...captured.map((entry) => entry.image.width));
  const height =
    captured.reduce((total, entry) => total + entry.image.height, 0) + gap * (captured.length - 1);
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (context === null)
    return Effect.fail(new ScreenshotError({ message: "No 2D canvas context." }));
  if (captured.length > 1) {
    context.fillStyle = STACK_BACKGROUND;
    context.fillRect(0, 0, width, height);
  }
  let top = 0;
  for (const entry of captured) {
    context.save();
    context.translate(0, top);
    context.drawImage(entry.image, 0, 0);
    if (entry.marker !== null) drawBadge(context, scale, entry.marker);
    context.restore();
    top += entry.image.height + gap;
  }
  return attempt(() => canvas.convertToBlob({ type: "image/png" }));
}
