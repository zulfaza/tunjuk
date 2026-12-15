/**
 * Claude Code. Cmd+V in the terminal pastes the Markdown prompt; the prompt names the saved
 * screenshot. The PNG stays on the clipboard too, for Ctrl+V, which attaches a clipboard image.
 */

import { promptWithSavedScreenshot } from "./markdownPrompt.ts";
import type { Output } from "./output.ts";

export const claudeCodeOutput: Output = {
  name: "Claude Code",
  destination: "Claude Code",
  icon: "agents/claude-code.svg",
  description:
    "A Markdown prompt. The screenshot is saved to Downloads/web-annotate and is on the clipboard for Ctrl+V.",
  copy: (request) => {
    const { text, note } = promptWithSavedScreenshot(request);
    return {
      item: (image) =>
        new ClipboardItem(
          image === null ? { "text/plain": text } : { "text/plain": text, "image/png": image },
        ),
      note,
    };
  },
};
