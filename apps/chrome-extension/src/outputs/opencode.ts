/**
 * opencode. The clipboard gets text only. When the clipboard also holds an image, opencode
 * attaches the image and drops the text: the desktop composer does so on any paste, and the TUI
 * does so on Ctrl+V (it reads `image/png` before `text/plain`). See opencode
 * `packages/desktop/crates/session-view/src/composer/attachments.rs` (`paste`) and
 * `packages/tui/src/clipboard.ts` (`preferredTypes`). The prompt names the saved screenshot, and
 * the agent opens it from there.
 */

import { promptWithSavedScreenshot } from "./markdownPrompt.ts";
import type { Output } from "./output.ts";

export const opencodeOutput: Output = {
  name: "opencode",
  destination: "opencode",
  icon: "agents/opencode.svg",
  description:
    "A Markdown prompt, text only. The screenshot is saved to Downloads/web-annotate, and the prompt gives its path.",
  copy: (request) => {
    const { text, note } = promptWithSavedScreenshot(request);
    return {
      // No image: it would replace the prompt on paste.
      item: () => new ClipboardItem({ "text/plain": text }),
      note,
    };
  },
};
