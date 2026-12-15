/**
 * T3 Code: the composer imports the context records from text/html as annotation chips, and the
 * image as its own chip. See `t3Context.ts` for the format.
 */

import type { Output } from "./output.ts";
import { buildAnnotationClipboard } from "./t3Context.ts";

const SCREENSHOT_IMAGE_HTML = '<img alt="Annotation screenshot" src="t3-annotation.png">';

export const t3CodeOutput: Output = {
  name: "T3 Code",
  destination: "the T3 Code composer",
  icon: "agents/t3-code.svg",
  description: "Annotation chips and the screenshot. Paste into the T3 Code composer.",
  copy: ({ drafts }) => {
    const clipboard = drafts.then(buildAnnotationClipboard);
    const text = clipboard.then((value) => new Blob([value.text], { type: "text/plain" }));
    const html = (imageHtml: string) =>
      clipboard.then((value) => new Blob([value.html(imageHtml)], { type: "text/html" }));
    return {
      item: (image) =>
        new ClipboardItem(
          image === null
            ? { "text/plain": text, "text/html": html("") }
            : { "text/plain": text, "text/html": html(SCREENSHOT_IMAGE_HTML), "image/png": image },
        ),
      note: Promise.resolve(""),
    };
  },
};
