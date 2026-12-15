/**
 * The contract between the overlay and an output: a format that annotations are copied in for
 * one agent. To add an output, implement {@link Output} in its own file and add it to the
 * registry in `outputs/index.ts`; the options page and the overlay pick it up from there.
 */

import type { AnnotationDraft } from "../annotation.ts";

/**
 * What the overlay gives an output when the user copies. The values are promises because
 * `navigator.clipboard.write` must start inside the click or key handler; Chrome waits for the
 * promises in the clipboard item.
 */
export interface CopyRequest {
  readonly drafts: Promise<ReadonlyArray<AnnotationDraft>>;
  /** One PNG of all the screenshots, numbered when there are several. Rejects when none was taken. */
  readonly image: Promise<Blob>;
}

/** What an output puts on the clipboard. */
export interface ClipboardPayload {
  /** The clipboard item with the screenshot, or without it (null) when Chrome refuses the image. */
  readonly item: (image: Promise<Blob> | null) => ClipboardItem;
  /** Added to the success toast, with a leading space; empty when all went well. */
  readonly note: Promise<string>;
}

export interface Output {
  /** The agent's name, for the options page and the panel label. */
  readonly name: string;
  /** Where the user pastes, for "Paste into …" and "Copy for …". */
  readonly destination: string;
  /** One line for the options page: what the clipboard gets. */
  readonly description: string;
  /**
   * The agent's logo for the options page and the panel's agent menu: a path in the extension,
   * under `static/agents/` (web-accessible, see the manifest). The logos come from T3 Code's
   * model picker (`apps/mobile-nitro/src/features/modelPicker/icons`).
   */
  readonly icon: string;
  /** Builds the clipboard item. Runs synchronously inside the user's click or key press. */
  readonly copy: (request: CopyRequest) => ClipboardPayload;
}
