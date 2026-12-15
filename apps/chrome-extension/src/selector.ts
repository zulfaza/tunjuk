/**
 * The selector line the panel shows for an annotation: the element's CSS path, trimmed in the
 * middle to the width it has. Display only; the record sent to T3 keeps react-grab's selector.
 */

/** Tag and classes for each step up to the nearest id (or the body), e.g. `#root > div.a > p`. */
export function cssPath(element: Element): string {
  const steps: string[] = [];
  for (let node: Element | null = element; node !== null; node = node.parentElement) {
    if (node === document.body || node === document.documentElement) break;
    if (node.id) {
      steps.unshift(`#${CSS.escape(node.id)}`);
      break;
    }
    const classes = Array.from(node.classList, (name) => `.${CSS.escape(name)}`).join("");
    steps.unshift(`${node.tagName.toLowerCase()}${classes}`);
  }
  return steps.join(" > ") || element.tagName.toLowerCase();
}

const ELLIPSIS_STEP = "...";
const MIN_CUT_ANCHOR_CHARS = 12;

function cutEnd(text: string, size: number): string {
  return text.length <= size ? text : `${text.slice(0, Math.max(0, size - 1))}…`;
}

/**
 * Fits `selector` into `max` characters. The last step (the element itself) stays whole. The
 * first step (its anchor) stays whole when it fits, is cut at its end when at least a few
 * characters fit, and is left out otherwise. The steps between become "...", except the ones
 * just above the element that still fit:
 * `#diff-comparison-viewer-container > ... > div.header__aOWhon`.
 */
export function trimSelector(selector: string, max: number): string {
  if (selector.length <= max) return selector;
  const steps = selector.split(" > ");
  const first = steps[0] ?? "";
  const last = steps.at(-1) ?? "";
  if (steps.length < 2 || last.length + ELLIPSIS_STEP.length + 3 > max) {
    return cutEnd(selector, max);
  }
  const room = max - last.length - ` > ${ELLIPSIS_STEP} > `.length;
  const anchor =
    first.length <= room ? first : room >= MIN_CUT_ANCHOR_CHARS ? cutEnd(first, room) : null;
  const head = anchor === null ? ELLIPSIS_STEP : `${anchor} > ${ELLIPSIS_STEP}`;
  let tail = last;
  for (let index = steps.length - 2; index > 0; index -= 1) {
    const wider = `${steps[index]} > ${tail}`;
    if (head.length + 3 + wider.length > max) break;
    tail = wider;
  }
  return `${head} > ${tail}`;
}

let measure: CanvasRenderingContext2D | null = null;

/**
 * Trims each `[data-selector]` element to its own width. The font is monospace, so one
 * character's width gives the budget. Call it after the elements are laid out.
 */
export function fitSelectors(root: ParentNode): void {
  measure ??= document.createElement("canvas").getContext("2d");
  if (measure === null) return;
  for (const node of root.querySelectorAll<HTMLElement>("[data-selector]")) {
    const full = node.dataset.selector ?? "";
    measure.font = getComputedStyle(node).font;
    const charWidth = measure.measureText("0").width;
    const max = charWidth > 0 ? Math.floor(node.clientWidth / charWidth) : full.length;
    node.textContent = trimSelector(full, max);
  }
}
