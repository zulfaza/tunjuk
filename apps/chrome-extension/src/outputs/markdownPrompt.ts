/**
 * A Markdown prompt for coding agents that take a text paste (Claude Code, Codex, opencode). A
 * terminal paste carries only text, so the screenshot is a file that the agent opens by its
 * path. {@link promptWithSavedScreenshot} saves the file and builds the prompt.
 */

import * as Effect from "effect/Effect";

import {
  normalizeElementDetails,
  type AnnotationDraft,
  type ElementContextDetails,
} from "../annotation.ts";
import { saveScreenshot } from "../screenshot.ts";
import type { ClipboardPayload, CopyRequest } from "./output.ts";

/** Where the agent finds the screenshot, or why it has none. */
export type ScreenshotFile =
  | { readonly kind: "saved"; readonly path: string }
  | { readonly kind: "missing"; readonly reason: string };

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** A fence longer than any backtick run in `body`, so page HTML cannot close it. */
function fenced(language: string, body: string): string {
  const longest = Math.max(2, ...Array.from(body.matchAll(/`+/g), (match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${language}\n${body}\n${fence}`;
}

function sourceLine(details: ElementContextDetails): string | null {
  const source = details.source;
  const file = source?.fileName;
  if (!file) return details.componentName ? `Component: ${details.componentName}` : null;
  const position = [source.lineNumber, source.columnNumber]
    .filter((part) => part !== null)
    .join(":");
  const location = position ? `${file}:${position}` : file;
  const name = details.componentName ?? source.functionName;
  return name ? `Component: ${name} (${location})` : `Source: ${location}`;
}

function elementSection(details: ElementContextDetails, index: number): string {
  const lines = [`Element ${index + 1}: <${details.tagName}>`];
  if (details.selector) lines.push(`Selector: \`${details.selector}\``);
  const source = sourceLine(details);
  if (source) lines.push(source);
  if (details.htmlPreview) lines.push(fenced("html", details.htmlPreview));
  if (details.styles) lines.push(fenced("css", details.styles));
  return lines.join("\n");
}

function annotationSection(draft: AnnotationDraft, numbered: boolean): string {
  const elements = draft.elements.flatMap((target) => {
    const details = normalizeElementDetails(target.details);
    return details ? [details] : [];
  });
  const targets = [
    ...(elements.length > 0 ? [plural(elements.length, "element")] : []),
    ...(draft.regionCount > 0 ? [plural(draft.regionCount, "marked area")] : []),
  ].join(", ");
  const comment = draft.comment.trim() || "(no comment)";
  const heading =
    numbered && draft.marker !== null ? `## ${draft.marker}. ${comment}` : `## ${comment}`;
  return [heading, `Target: ${targets || "the page"}`, ...elements.map(elementSection)].join(
    "\n\n",
  );
}

function screenshotLine(file: ScreenshotFile, numbered: boolean): string {
  switch (file.kind) {
    case "saved":
      return numbered
        ? `Screenshot: ${file.path} (one crop per annotation, with the same numbers)`
        : `Screenshot: ${file.path}`;
    case "missing":
      return `No screenshot: ${file.reason}`;
  }
}

export function buildMarkdownPrompt(
  drafts: ReadonlyArray<AnnotationDraft>,
  screenshot: ScreenshotFile,
): string {
  const first = drafts[0];
  if (first === undefined) return "";
  const numbered = drafts.length > 1;
  const page = first.pageTitle ? `${first.pageTitle} (${first.pageUrl})` : first.pageUrl;
  const intro = numbered
    ? `I annotated ${drafts.length} things on ${page}. Make the changes in the comments.`
    : `I annotated ${page}. Make the change in the comment.`;
  return [
    intro,
    screenshotLine(screenshot, numbered),
    ...drafts.map((draft) => annotationSection(draft, numbered)),
  ].join("\n\n");
}

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const saveFile = (png: Blob): Promise<ScreenshotFile> =>
  Effect.runPromise(
    saveScreenshot(png).pipe(
      Effect.match({
        onSuccess: (path): ScreenshotFile => ({ kind: "saved", path }),
        onFailure: ({ message }): ScreenshotFile => ({ kind: "missing", reason: message }),
      }),
    ),
  );

/**
 * Saves the screenshot under Downloads and builds the prompt that names its path. Gives the
 * prompt as a text/plain blob and the toast note; each output decides what else goes on the
 * clipboard.
 */
export function promptWithSavedScreenshot({ drafts, image }: CopyRequest): {
  readonly text: Promise<Blob>;
  readonly note: ClipboardPayload["note"];
} {
  const file = image.then(saveFile, (error: unknown): ScreenshotFile => ({
    kind: "missing",
    reason: reasonOf(error),
  }));
  return {
    text: Promise.all([drafts, file]).then(
      ([list, screenshot]) =>
        new Blob([buildMarkdownPrompt(list, screenshot)], { type: "text/plain" }),
    ),
    // When no screenshot was taken, the overlay's toast already says so.
    note: Promise.all([image, file]).then(
      ([, screenshot]) =>
        screenshot.kind === "missing" ? ` The screenshot was not saved: ${screenshot.reason}` : "",
      () => "",
    ),
  };
}
