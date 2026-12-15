/**
 * Injects the overlay into the active tab when the toolbar button or its shortcut runs, takes
 * the screenshot for the content script, and saves screenshots for the agents that read them by
 * path. `activeTab` grants the injection and the capture, so the extension needs no host
 * permissions.
 */

import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

import {
  decodeBackgroundRequest,
  type BackgroundRequest,
  type CaptureResponse,
  type OpenOptionsResponse,
  type SaveScreenshotResponse,
} from "./protocol.ts";

class InjectError extends Data.TaggedError("InjectError")<{ readonly cause: unknown }> {}
class CaptureError extends Data.TaggedError("CaptureError")<{ readonly reason: string }> {}
class DownloadError extends Data.TaggedError("DownloadError")<{ readonly reason: string }> {}

const DOWNLOAD_TIMEOUT = "15 seconds";
const SCREENSHOT_FOLDER = "web-annotate";

const reasonOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

// ---- inject ----

const inject = (tabId: number) => {
  const target = { tabId };
  const run = (injection: chrome.scripting.ScriptInjection<[], unknown>) =>
    Effect.tryPromise({
      try: () => chrome.scripting.executeScript(injection),
      catch: (cause) => new InjectError({ cause }),
    });
  // The page world first, so it listens before the overlay sends its first request.
  return run({ target, files: ["pageWorld.js"], world: "MAIN" }).pipe(
    Effect.andThen(run({ target, files: ["content.js"] })),
    Effect.catchTag("InjectError", ({ cause }) =>
      Effect.sync(() => console.warn("Web Annotate cannot run on this page.", cause)),
    ),
  );
};

chrome.action.onClicked.addListener((tab) => {
  if (tab.id !== undefined) Effect.runFork(inject(tab.id));
});

// ---- capture ----

const captureVisibleTab = (windowId: number) =>
  Effect.tryPromise({
    try: () => chrome.tabs.captureVisibleTab(windowId, { format: "png" }),
    catch: (cause) => new CaptureError({ reason: reasonOf(cause) }),
  });

// ---- save ----

const timestamp = (date: Date): string => {
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
};

const downloads = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => new DownloadError({ reason: reasonOf(cause) }),
  });

/** Ends when the download completes; fails when Chrome interrupts it. */
const awaitDownload = (id: number) =>
  Effect.callback<void, DownloadError>((resume) => {
    const settle = (state: string | undefined, error: string | undefined) => {
      if (state === "complete") resume(Effect.void);
      else if (state === "interrupted") {
        resume(Effect.fail(new DownloadError({ reason: error ?? "The download was stopped." })));
      }
    };
    const onChanged = (delta: chrome.downloads.DownloadDelta) => {
      if (delta.id === id) settle(delta.state?.current, delta.error?.current);
    };
    chrome.downloads.onChanged.addListener(onChanged);
    // The download can finish before the listener is added.
    void chrome.downloads.search({ id }).then(([item]) => settle(item?.state, item?.error));
    return Effect.sync(() => chrome.downloads.onChanged.removeListener(onChanged));
  });

/** Saves the PNG under Downloads and gives its absolute path. */
const saveScreenshot = Effect.fn("saveScreenshot")(function* (dataUrl: string) {
  const id = yield* downloads(() =>
    chrome.downloads.download({
      url: dataUrl,
      filename: `${SCREENSHOT_FOLDER}/annotation-${timestamp(new Date())}.png`,
      conflictAction: "uniquify",
      saveAs: false,
    }),
  );
  yield* awaitDownload(id).pipe(
    Effect.timeoutOrElse({
      duration: DOWNLOAD_TIMEOUT,
      orElse: () => Effect.fail(new DownloadError({ reason: "The download did not finish." })),
    }),
  );
  const [item] = yield* downloads(() => chrome.downloads.search({ id }));
  if (item === undefined || item.filename === "") {
    return yield* new DownloadError({ reason: "Chrome did not give the file's path." });
  }
  // The file stays; only its row in the downloads list goes.
  yield* downloads(() => chrome.downloads.erase({ id })).pipe(Effect.ignore);
  return item.filename;
});

// ---- messages ----

const handle = (
  request: BackgroundRequest,
  windowId: number,
): Effect.Effect<CaptureResponse | SaveScreenshotResponse | OpenOptionsResponse> => {
  switch (request.type) {
    case "web-annotate/capture-visible-tab":
      return captureVisibleTab(windowId).pipe(
        Effect.match({
          onSuccess: (dataUrl): CaptureResponse => ({ ok: true, dataUrl }),
          onFailure: ({ reason }): CaptureResponse => ({ ok: false, error: reason }),
        }),
      );
    case "web-annotate/open-options":
      return Effect.tryPromise(() => chrome.runtime.openOptionsPage()).pipe(
        Effect.match({
          onSuccess: (): OpenOptionsResponse => ({ ok: true }),
          onFailure: (): OpenOptionsResponse => ({
            ok: false,
            error: "Chrome did not open the settings page.",
          }),
        }),
      );
    case "web-annotate/save-screenshot":
      return saveScreenshot(request.dataUrl).pipe(
        Effect.match({
          onSuccess: (path): SaveScreenshotResponse => ({ ok: true, path }),
          onFailure: ({ reason }): SaveScreenshotResponse => ({ ok: false, error: reason }),
        }),
      );
  }
};

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  const request = decodeBackgroundRequest(message);
  const windowId = sender.tab?.windowId;
  if (request._tag === "None" || windowId === undefined) return false;
  void Effect.runPromise(handle(request.value, windowId)).then(sendResponse);
  return true;
});
