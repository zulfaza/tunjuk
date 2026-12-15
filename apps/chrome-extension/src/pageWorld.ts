/**
 * Runs in the page's own world (`world: "MAIN"`): React fibers cannot be read from the isolated
 * content script. It answers element-context requests from the content script over DOM events.
 * On a page without React, react-grab still returns the selector, HTML and styles.
 */

import { getElementContext } from "react-grab/primitives";

import { PAGE_REQUEST_EVENT, PAGE_RESPONSE_EVENT, PAGE_TARGET_ATTRIBUTE } from "./pageEvents.ts";

const INSTALLED = Symbol.for("web-annotate.page-world");

async function answer(requestId: string): Promise<void> {
  const element = document.querySelector(`[${PAGE_TARGET_ATTRIBUTE}="${CSS.escape(requestId)}"]`);
  if (element === null) return;
  // The marker only finds the element; it must not show in the captured HTML or selector.
  element.removeAttribute(PAGE_TARGET_ATTRIBUTE);
  const respond = (context: object) =>
    document.dispatchEvent(
      new CustomEvent(PAGE_RESPONSE_EVENT, {
        detail: JSON.stringify({ requestId, ...context }),
      }),
    );
  try {
    const context = await getElementContext(element);
    const frame = context.stack[0];
    respond({
      selector: context.selector,
      htmlPreview: context.htmlPreview,
      componentName: context.componentName,
      styles: context.styles,
      source: frame
        ? {
            functionName: frame.functionName ?? null,
            fileName: frame.fileName ?? context.filePath,
            lineNumber: frame.lineNumber ?? context.lineNumber,
            columnNumber: frame.columnNumber ?? context.columnNumber,
          }
        : null,
    });
  } catch {
    respond({});
  }
}

const installed: unknown = Reflect.get(window, INSTALLED);
if (installed !== true) {
  Reflect.set(window, INSTALLED, true);
  document.addEventListener(PAGE_REQUEST_EVENT, (event) => {
    if (event instanceof CustomEvent && typeof event.detail === "string") {
      void answer(event.detail);
    }
  });
}
