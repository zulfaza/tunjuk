/**
 * The annotation overlay. Runs in the isolated world of the active tab, draws inside a closed
 * shadow root, and copies the annotations through the output set on the options page (see
 * `outputs/`). Ported in part from t3code `apps/desktop/src/preview/PickPreload.ts`.
 *
 * Gestures: click selects an element, shift-click adds or removes one, drag marks an area
 * (shift-drag adds it). Each annotation is a selection plus a comment. "Add another" saves the
 * current one as a numbered pin and starts the next; click a saved one to edit its comment;
 * Copy writes them all as one paste. The panel can be minimized to one bar.
 * Keys: Cmd/Ctrl+Enter adds the annotation (saves while editing), Cmd/Ctrl+Shift+C copies,
 * Cmd/Ctrl+Backspace clears the current annotation, Cmd/Ctrl+. minimizes or opens the panel, Esc
 * steps back (edit, then selection, then the overlay).
 */

import * as Effect from "effect/Effect";

import type { AnnotationDraft, ElementContextDetails } from "./annotation.ts";
import { OUTPUT_IDS, OUTPUTS, type OutputId } from "./outputs/index.ts";
import {
  PAGE_REQUEST_EVENT,
  PAGE_RESPONSE_EVENT,
  PAGE_TARGET_ATTRIBUTE,
  parsePageElementContext,
  type PageElementContext,
} from "./protocol.ts";
import { captureCrop, composeShots, shotObjectUrl, type Rect, type Shot } from "./screenshot.ts";
import { cssPath, fitSelectors } from "./selector.ts";
import {
  loadSettings,
  openOptionsPage,
  saveSettings,
  watchSettings,
  type Settings,
} from "./settings.ts";

const ACTIVE_SESSION = Symbol.for("web-annotate.session");
/** The value of {@link ACTIVE_SESSION} while the settings load, before the overlay opens. */
const STARTING = Symbol.for("web-annotate.starting");
const Z_INDEX_MAX = "2147483647";
const DRAG_THRESHOLD_PX = 4;
const MIN_REGION_PX = 3;
const SCREENSHOT_PADDING_PX = 20;
const ELEMENT_CONTEXT_TIMEOUT_MS = 5_000;
const FALLBACK_HTML_PREVIEW_MAX_CHARS = 500;
// Chrome allows two captureVisibleTab calls a second.
const CAPTURE_SPACING_MS = 550;
const TOAST_MS = 4_000;

interface Point {
  readonly x: number;
  readonly y: number;
}

type Target =
  | {
      readonly kind: "element";
      readonly id: string;
      readonly element: Element;
      /** The CSS path the panel shows; the record uses `details.selector`. */
      readonly path: string;
      readonly details: Promise<ElementContextDetails>;
      readonly outline: HTMLDivElement;
      /** The tag name chip; only the annotation being made shows it. */
      readonly label: HTMLDivElement;
    }
  | {
      readonly kind: "region";
      readonly id: string;
      /** Document coordinates, so the region stays on its content when the page scrolls. */
      readonly documentRect: Rect;
      readonly outline: HTMLDivElement;
    };

type Thumbnail =
  | { readonly kind: "pending" }
  | { readonly kind: "ready"; readonly url: string }
  | { readonly kind: "missing" };

/** A finished annotation. Its number is its position in the list, so removal renumbers. */
interface SavedAnnotation {
  readonly id: number;
  readonly targets: ReadonlyArray<Target>;
  readonly comment: string;
  readonly shot: Promise<Shot>;
  readonly thumbnail: Thumbnail;
  readonly pin: HTMLDivElement;
}

/** What the composer at the bottom of the panel is doing. */
type ComposerMode = { readonly kind: "new" } | { readonly kind: "editing"; readonly id: number };

type Gesture =
  | { readonly kind: "idle" }
  | { readonly kind: "pressing"; readonly start: Point; readonly additive: boolean }
  | { readonly kind: "dragging"; readonly start: Point; readonly additive: boolean };

type Phase = { readonly kind: "annotating" } | { readonly kind: "copying" };

type ToastTone = "success" | "warning" | "error";

// ---- geometry ----

const normalizeRect = (start: Point, end: Point): Rect => ({
  x: Math.min(start.x, end.x),
  y: Math.min(start.y, end.y),
  width: Math.abs(end.x - start.x),
  height: Math.abs(end.y - start.y),
});

const viewportRect = (element: Element): Rect => {
  const rect = element.getBoundingClientRect();
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
};

const targetRect = (target: Target): Rect =>
  target.kind === "element"
    ? viewportRect(target.element)
    : {
        ...target.documentRect,
        x: target.documentRect.x - window.scrollX,
        y: target.documentRect.y - window.scrollY,
      };

function unionRect(rects: ReadonlyArray<Rect>, padding: number): Rect | null {
  if (rects.length === 0) return null;
  const left = Math.min(...rects.map((rect) => rect.x)) - padding;
  const top = Math.min(...rects.map((rect) => rect.y)) - padding;
  const right = Math.max(...rects.map((rect) => rect.x + rect.width)) + padding;
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.height)) + padding;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function clipToViewport(rect: Rect | null): Rect | null {
  if (rect === null) return null;
  const left = Math.max(0, rect.x);
  const top = Math.max(0, rect.y);
  const right = Math.min(window.innerWidth, rect.x + rect.width);
  const bottom = Math.min(window.innerHeight, rect.y + rect.height);
  return right - left >= 1 && bottom - top >= 1
    ? { x: left, y: top, width: right - left, height: bottom - top }
    : null;
}

// ---- hit testing ----

interface PickScope {
  elementsFromPoint(x: number, y: number): Element[];
  contains(node: Node | null): boolean;
}

// Document hit-testing retargets shadow content to its host, so descend into open roots.
// Port of t3code `apps/desktop/src/preview/PickTarget.ts`.
function pickElementAtPoint(
  scope: PickScope,
  point: Point,
  isExcluded: (element: Element) => boolean,
): Element | null {
  for (const candidate of scope.elementsFromPoint(point.x, point.y)) {
    if (!scope.contains(candidate) || isExcluded(candidate)) continue;
    const inner = candidate.shadowRoot
      ? pickElementAtPoint(candidate.shadowRoot, point, isExcluded)
      : null;
    return inner ?? candidate;
  }
  return null;
}

function describeElement(element: Element): string {
  const id = element.id ? `#${element.id}` : "";
  const classes = Array.from(element.classList)
    .slice(0, 2)
    .map((name) => `.${name}`)
    .join("");
  return `${element.tagName.toLowerCase()}${id}${classes}`;
}

function describeTargets(targets: ReadonlyArray<Target>): string {
  const elements = targets.filter((target) => target.kind === "element").length;
  const regions = targets.length - elements;
  const parts: string[] = [];
  if (elements > 0) parts.push(`${elements} element${elements === 1 ? "" : "s"}`);
  if (regions > 0) parts.push(`${regions} area${regions === 1 ? "" : "s"}`);
  return parts.join(", ");
}

/** The selector line for a selection: its first element, or the size of its first area. */
function targetsSelector(targets: ReadonlyArray<Target>): string {
  const element = targets.find((target) => target.kind === "element");
  if (element?.kind === "element") return element.path;
  const region = targets[0];
  return region?.kind === "region"
    ? `area ${Math.round(region.documentRect.width)} × ${Math.round(region.documentRect.height)}`
    : "";
}

// ---- element context ----

let requestCounter = 0;

/** Asks the page world for React context. Resolves null on timeout or on a non-React failure. */
function requestPageContext(element: Element): Promise<PageElementContext | null> {
  requestCounter += 1;
  const requestId = `${Date.now().toString(36)}-${requestCounter}`;
  return new Promise((resolve) => {
    const finish = (context: PageElementContext | null) => {
      clearTimeout(timer);
      document.removeEventListener(PAGE_RESPONSE_EVENT, onResponse);
      if (element.getAttribute(PAGE_TARGET_ATTRIBUTE) === requestId) {
        element.removeAttribute(PAGE_TARGET_ATTRIBUTE);
      }
      resolve(context);
    };
    const onResponse = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const context = parsePageElementContext(event.detail);
      if (context?.requestId === requestId) finish(context);
    };
    const timer = setTimeout(() => finish(null), ELEMENT_CONTEXT_TIMEOUT_MS);
    document.addEventListener(PAGE_RESPONSE_EVENT, onResponse);
    element.setAttribute(PAGE_TARGET_ATTRIBUTE, requestId);
    document.dispatchEvent(new CustomEvent(PAGE_REQUEST_EVENT, { detail: requestId }));
  });
}

/** Keeps the tag and HTML when the React lookup fails or stalls. */
async function captureElementDetails(element: Element): Promise<ElementContextDetails> {
  const context = await requestPageContext(element);
  return {
    pageUrl: location.href,
    pageTitle: document.title.trim() || null,
    tagName: element.tagName.toLowerCase(),
    selector: context?.selector ?? null,
    htmlPreview:
      context?.htmlPreview ?? element.outerHTML.slice(0, FALLBACK_HTML_PREVIEW_MAX_CHARS),
    componentName: context?.componentName ?? null,
    source: context?.source ?? null,
    styles: context?.styles ?? "",
  };
}

// ---- UI ----

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// The look of zed.dev: a cool blue-grey surface (OKLCH hue 273), thin translucent borders, small
// radii (6 panel, 4 controls, 2 chips), translucent buttons, and a blue tint for the main action.
// Spacing is on a 4/8/12/16/20 scale. Blue marks what is being made or edited; light grey marks
// what is saved, on the page and in the screenshot.
const TOKENS = `
:host {
  all: initial;
  --bg: oklch(0.18 0.0075 273);
  --raised: oklch(0.225 0.009 273);
  --ink: oklch(0.92 0.005 273);
  --sub: oklch(0.74 0.014 273);
  --faint: oklch(0.6 0.014 273);
  --line: oklch(0.64 0.02 273 / 0.16);
  --line-strong: oklch(0.64 0.02 273 / 0.28);
  --fill: oklch(0.74 0.014 273 / 0.06);
  --fill-hover: oklch(0.74 0.014 273 / 0.12);
  --accent: oklch(0.78 0.12 255);
  --mark: oklch(0.72 0.15 255);
  --blue-fill: oklch(0.707 0.165 255 / 0.14);
  --blue-fill-hover: oklch(0.707 0.165 255 / 0.22);
  --blue-line: oklch(0.81 0.105 252 / 0.3);
  --blue-ink: oklch(0.93 0.035 250);
  --button: oklch(0.85 0.008 273);
  --button-ink: oklch(0.18 0.0075 273);
  --badge: oklch(0.3 0.01 273);
  --r-sm: 2px; --r: 4px; --r-lg: 6px;
  --s1: 4px; --s2: 8px; --s3: 12px; --s4: 16px; --s5: 20px;
  --font: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  --mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
}
* { box-sizing: border-box; }
`;

const OVERLAY_CSS = `${TOKENS}
.layer { position: fixed; inset: 0; cursor: crosshair; pointer-events: auto; }
.layer.paused { cursor: default; }

.box { position: fixed; left: 0; top: 0; pointer-events: none; display: none;
  border: 2px solid var(--mark); background: color-mix(in srgb, var(--mark) 10%, transparent); }
/* No fill: the hover box can cover the whole page, and a fill would flash on every move. */
.box.hover { border-style: dashed; background: none; }
.box.saved { border-color: var(--button); background: color-mix(in srgb, var(--button) 8%, transparent);
  box-shadow: 0 0 0 1px rgb(0 0 0 / .35); }
.box.saved.focus { border-color: var(--mark); background: color-mix(in srgb, var(--mark) 14%, transparent); }

.tag { position: fixed; left: 0; top: 0; pointer-events: none; display: none; max-width: 280px;
  overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
  background: var(--mark); color: var(--button-ink); padding: 2px 6px; border-radius: var(--r-sm);
  font: 500 11px/16px var(--mono); }

.pin { position: fixed; left: 0; top: 0; pointer-events: none; display: none;
  min-width: 22px; height: 22px; padding: 0 6px; background: var(--button); color: var(--button-ink);
  border-radius: var(--r-sm);
  font: 600 12px/22px var(--font); text-align: center; font-variant-numeric: tabular-nums;
  box-shadow: 0 0 0 1px rgb(0 0 0 / .45), 0 4px 12px -4px rgb(0 0 0 / .5); }
.pin.focus { background: var(--mark); }

.panel { position: fixed; right: 16px; bottom: 16px; width: min(392px, calc(100vw - 32px));
  max-height: calc(100vh - 32px); display: flex; flex-direction: column;
  pointer-events: auto; background: var(--bg); color: var(--ink); border: 1px solid var(--line-strong);
  border-radius: var(--r-lg); box-shadow: 0 12px 32px -12px rgb(0 0 0 / .6); font: 14px/20px var(--font);
  font-variant-numeric: tabular-nums; }
.panel.minimized { width: auto; }
.minimized .list, .minimized .composer { display: none; }
[hidden] { display: none !important; }
.shot-holder { display: contents; }
.row.enter { animation: row-in 180ms cubic-bezier(.2, 0, 0, 1); }
.shot img { animation: fade-in 160ms ease-out; }
@keyframes row-in { from { opacity: 0; transform: translateY(6px); } }
@keyframes fade-in { from { opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .row.enter, .shot img { animation: none; } }

header { display: flex; align-items: center; gap: var(--s2); padding: var(--s3) var(--s3) var(--s3) var(--s5);
  border-bottom: 1px solid var(--line); font-weight: 500; letter-spacing: -0.01em; flex: none; }
.minimized header { border-bottom: 0; gap: var(--s3); }
header > svg { width: 16px; height: 16px; color: var(--sub); }
/* The agent menu. The title is a quiet button; the menu opens below it, or above it when the
   panel is minimized to its bottom bar. */
.agent-menu { position: relative; display: inline-flex; margin-left: calc(var(--s2) * -1); }
button.agent { height: 28px; padding: 0 6px 0 var(--s2); gap: var(--s1); background: transparent;
  border-color: transparent; font-weight: 500; }
button.agent > svg { color: var(--sub); transition: rotate .12s ease-out; }
button.agent.open { background: var(--fill-hover); }
button.agent.open > svg { rotate: 180deg; }
.menu { position: absolute; top: calc(100% + 6px); left: 0; z-index: 1; width: 220px; padding: var(--s1);
  background: var(--bg); border: 1px solid var(--line-strong); border-radius: var(--r-lg);
  box-shadow: 0 12px 24px -8px rgb(0 0 0 / .6); font-weight: 400; letter-spacing: normal; }
.minimized .menu { top: auto; bottom: calc(100% + 6px); }
.menu .item { display: flex; width: 100%; height: 30px; justify-content: flex-start; padding: 0 var(--s2);
  background: transparent; border-color: transparent; font-size: 13px; }
/* Each logo sits on the same small tile, as on the options page. */
.menu .logo { width: 20px; height: 20px; padding: 3px; flex: none; object-fit: contain;
  background: var(--fill); border: 1px solid var(--line); border-radius: var(--r-sm); }
.menu .item:hover, .menu .item:focus-visible { background: var(--fill-hover); outline: none; }
.menu .item > svg { margin-left: auto; color: var(--accent); visibility: hidden; }
.menu .item[aria-checked="true"] > svg { visibility: visible; }
.menu .item.more { color: var(--sub); }
/* Centers the 14px settings icon under the 20px logos. */
.menu .item.more { padding-left: 11px; }
.menu .item.more > svg { margin-left: 0; color: inherit; visibility: visible; }
.menu hr { margin: var(--s1) 0; border: 0; border-top: 1px solid var(--line); }
@media (prefers-reduced-motion: reduce) { button.agent > svg { transition: none; } }
.count { background: var(--fill); border: 1px solid var(--line); border-radius: var(--r-sm);
  padding: 0 6px; font: 400 11px/18px var(--mono); color: var(--sub); }
.tools { display: flex; margin-left: calc(var(--s1) * -1); }
.push { margin-left: auto; }
.minimized .push { margin-left: var(--s2); }

button { display: inline-flex; align-items: center; justify-content: center; gap: var(--s2);
  height: 32px; padding: 0 var(--s3); border: 1px solid var(--line-strong); border-radius: var(--r);
  background: var(--fill); color: var(--ink); font: 400 14px/1 var(--font); letter-spacing: -0.01em;
  white-space: nowrap; cursor: pointer; }
button:hover:not(:disabled) { background: var(--fill-hover); }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
button:disabled { opacity: .45; cursor: default; }
button.primary { background: var(--blue-fill); color: var(--blue-ink); border-color: var(--blue-line); }
button.primary:hover:not(:disabled) { background: var(--blue-fill-hover); }
button.plain, button.icon { background: transparent; border-color: transparent; color: var(--sub); }
button.plain:hover:not(:disabled), button.icon:hover:not(:disabled) { color: var(--ink); }
button.icon { width: 32px; padding: 0; }

/* Shortcut hints, shown while the shortcut modifier is held. A text button swaps its label for
   its keys; both sit in one grid cell, so the button keeps its width. The icon buttons are too
   narrow for keys, so they keep their icons and one small tooltip above them lists their keys. */
button.swap { display: inline-grid; }
.swap > .label, .swap > .keys { grid-area: 1 / 1; display: inline-flex; align-items: center;
  justify-content: center; gap: var(--s2); transition: opacity .12s ease-out, translate .12s ease-out; }
.swap > .keys { gap: var(--s1); opacity: 0; translate: 0 3px; }
.panel.hints .swap > .label { opacity: 0; translate: 0 -3px; }
.panel.hints .swap > .keys { opacity: 1; translate: 0 0; }
.tools { position: relative; }
/* Bottom: 12px header padding + 6px gap, so the tooltip clears the panel's top edge. Each row is
   an action on the left and its keys on the right; the keys line up on the right edge. */
/* Right: past the 12px header padding and the 1px border, so it lines up with the panel edge. */
.tip { position: absolute; right: calc(-1 * var(--s3) - 1px); bottom: calc(100% + 18px); display: grid;
  grid-template-columns: auto auto; align-items: center; gap: var(--s1) var(--s4);
  padding: 6px 6px 6px var(--s3); background: var(--bg); color: var(--sub);
  border: 1px solid var(--line-strong); border-radius: var(--r-lg);
  box-shadow: 0 6px 16px -6px rgb(0 0 0 / .55); font: 400 12px/20px var(--font); white-space: nowrap;
  pointer-events: none; opacity: 0; translate: 0 3px; transition: opacity .12s ease-out, translate .12s ease-out; }
.tip .keys { display: flex; justify-content: flex-end; gap: var(--s1); color: var(--ink); }
.panel.hints .tip { opacity: 1; translate: 0 0; }
/* One square cap per key, filled with the ink of whatever it sits on. */
kbd { display: inline-grid; place-items: center; min-width: 20px; height: 20px; padding: 0 5px;
  border-radius: var(--r); background: color-mix(in oklab, currentColor 12%, transparent);
  font: 500 11px/1 var(--font); }
kbd.glyph { font-size: 13px; font-weight: 400; }
@media (prefers-reduced-motion: reduce) {
  .swap > .label, .swap > .keys, .tip { transition: none; translate: none; }
}
/* Lucide defaults, at the 14px size T3 Code uses. */
svg { width: 14px; height: 14px; flex: none; stroke: currentColor; stroke-width: 2; fill: none;
  stroke-linecap: round; stroke-linejoin: round; }

.list { overflow-y: auto; flex: 0 1 auto; max-height: 288px; }
.list:empty { display: none; }
.row { display: flex; align-items: flex-start; gap: var(--s4); padding: var(--s4) var(--s5);
  border-bottom: 1px solid var(--line); cursor: pointer; outline: none; }
.row:hover { background: var(--fill); }
.row.active { background: var(--fill-hover); box-shadow: inset 2px 0 var(--accent); }

.shot { position: relative; flex: none; width: 80px; height: 48px; background: oklch(0.15 0.007 273);
  border-radius: var(--r-sm); overflow: hidden; box-shadow: inset 0 0 0 1px var(--line-strong); }
.shot img { display: block; width: 100%; height: 100%; object-fit: cover; }
.shot.slot { background: transparent; box-shadow: none; border: 1px dashed var(--line-strong); }
.num { position: absolute; left: 0; top: 0; display: grid; place-items: center; min-width: 20px; height: 20px;
  padding: 0 var(--s1); background: var(--badge); color: var(--ink); border-radius: 0 0 var(--r-sm) 0;
  font: 500 11px/1 var(--mono); }
.slot .num { background: transparent; color: var(--accent); }

.text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.note.empty { color: var(--sub); }
.selector { display: block; font: 10.5px/14px var(--mono); color: var(--faint); white-space: nowrap;
  overflow: hidden; margin-bottom: 6px; }

.composer { padding: var(--s5); flex: none; }
.line { display: flex; align-items: flex-start; gap: var(--s4); }
.target { flex: 1; min-width: 0; padding-top: 2px; font-weight: 500; letter-spacing: -0.01em; }
.target .selector, .target .hint { margin: 6px 0 0; }
.hint { display: block; font-size: 12px; line-height: 16px; font-weight: 400; color: var(--sub); }
.field { margin-top: var(--s4); border: 1px solid var(--line-strong); border-radius: var(--r);
  background: oklch(0.15 0.007 273 / 0.5); overflow: hidden; }
.field:focus-within { border-color: var(--accent); }
textarea { display: block; width: 100%; min-height: 88px; resize: vertical; border: 0; outline: none;
  background: transparent; color: var(--ink); padding: var(--s3); font: 14px/20px var(--font); }
textarea::placeholder { color: var(--sub); }
.bar { display: flex; align-items: center; gap: var(--s2); padding: var(--s2) var(--s2) var(--s2) var(--s3);
  border-top: 1px solid var(--line); }
`;

const TOAST_CSS = `${TOKENS}
.toast { position: fixed; left: 50%; bottom: 24px; translate: -50% 0;
  max-width: min(480px, calc(100vw - 32px)); padding: var(--s3) var(--s4);
  color: var(--ink); background: var(--bg); border: 1px solid var(--line-strong); border-left-width: 3px;
  border-radius: var(--r-lg);
  box-shadow: 0 8px 24px -12px rgb(0 0 0 / .5); font: 14px/20px var(--font); }
.toast.success { border-left-color: oklch(0.78 0.15 150); }
.toast.warning { border-left-color: oklch(0.83 0.14 85); }
.toast.error { border-left-color: oklch(0.7 0.16 25); }
`;

// Lucide icons (lucide-react 0.564.0), the set T3 Code uses: message-square, copy, plus, x,
// trash-2, minus, chevron-up, chevron-down, check, settings. Lucide draws copy with a <rect> and
// settings with a <circle>; here each is the same shape as a path.
const ICONS = {
  note: "M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z",
  copy: "M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2",
  plus: "M5 12h14 M12 5v14",
  close: "M18 6 6 18 M6 6l12 12",
  trash:
    "M10 11v6 M14 11v6 M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6 M3 6h18 M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2",
  minimize: "M5 12h14",
  expand: "m18 15-6-6-6 6",
  chevronDown: "m6 9 6 6 6-6",
  check: "M20 6 9 17l-5-5",
  settings:
    "M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915 M9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
} as const;

function icon(name: keyof typeof ICONS): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

function createHost(): { readonly host: HTMLElement; readonly root: ShadowRoot } {
  const host = document.createElement("web-annotate-overlay");
  host.style.cssText = `position:fixed;inset:0;z-index:${Z_INDEX_MAX};pointer-events:none;`;
  const root = host.attachShadow({ mode: "closed" });
  return { host, root };
}

function showToast(message: string, tone: ToastTone): void {
  const { host, root } = createHost();
  const style = document.createElement("style");
  style.textContent = TOAST_CSS;
  const toast = document.createElement("div");
  toast.className = `toast ${tone}`;
  toast.setAttribute("role", "status");
  toast.textContent = message;
  root.append(style, toast);
  document.documentElement.append(host);
  setTimeout(() => host.remove(), TOAST_MS);
}

function node<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  ...children: ReadonlyArray<Node | string>
): HTMLElementTagNameMap[K] {
  const created = document.createElement(tag);
  created.className = className;
  created.append(...children);
  return created;
}

function button(
  className: string,
  label: string,
  options: { readonly icon?: keyof typeof ICONS; readonly text?: boolean; readonly title?: string },
): HTMLButtonElement {
  const created = node("button", className);
  created.type = "button";
  created.setAttribute("aria-label", label);
  if (options.title !== undefined) created.title = options.title;
  if (options.icon !== undefined) created.append(icon(options.icon));
  if (options.text !== false) created.append(label);
  return created;
}

// ---- shortcut hints ----

/** The modifier the shortcuts show: Cmd on a Mac, Ctrl elsewhere. Both work on every system. */
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);

type ShortcutKey = "mod" | "shift" | "enter" | "esc" | "period" | "delete" | "C";

const KEY_LABELS: Record<ShortcutKey, string> = IS_MAC
  ? { mod: "⌘", shift: "⇧", enter: "↵", esc: "esc", period: ".", delete: "⌫", C: "C" }
  : {
      mod: "Ctrl",
      shift: "Shift",
      enter: "Enter",
      esc: "Esc",
      period: ".",
      delete: "Backspace",
      C: "C",
    };

/** Symbols that the system font draws small; their caps use a larger size. */
const GLYPH_KEYS: ReadonlySet<string> = new Set(["⌘", "⇧", "↵", "⌫"]);

const ADD_SHORTCUT: ReadonlyArray<ShortcutKey> = ["mod", "enter"];
const COPY_SHORTCUT: ReadonlyArray<ShortcutKey> = ["mod", "shift", "C"];
// Not ⌘M (macOS minimizes the window) or ⌘⇧M (Chrome's profile menu).
const MINIMIZE_SHORTCUT: ReadonlyArray<ShortcutKey> = ["mod", "period"];
const CLOSE_SHORTCUT: ReadonlyArray<ShortcutKey> = ["esc"];
// The Mac "delete" key is Backspace.
const CLEAR_SHORTCUT: ReadonlyArray<ShortcutKey> = ["mod", "delete"];

/** The shortcut as text, for tooltips: "⌘↵" on a Mac, "Ctrl+Enter" elsewhere. */
const shortcutText = (keys: ReadonlyArray<ShortcutKey>): string =>
  keys.map((key) => KEY_LABELS[key]).join(IS_MAC ? "" : "+");

/** Moves the button's content into a label and adds the key caps that replace it on a hint. */
function withShortcut(target: HTMLButtonElement, keys: ReadonlyArray<ShortcutKey>): void {
  const label = node("span", "label", ...Array.from(target.childNodes));
  target.classList.add("swap");
  target.replaceChildren(label, keyCaps("keys", keys));
}

/** One cap per key: `⌘` `⇧` `C`. */
function keyCaps(className: string, keys: ReadonlyArray<ShortcutKey>): HTMLSpanElement {
  const caps = node(
    "span",
    className,
    ...keys.map((key) => {
      const text = KEY_LABELS[key];
      return node("kbd", GLYPH_KEYS.has(text) ? "glyph" : "", text);
    }),
  );
  caps.setAttribute("aria-hidden", "true");
  return caps;
}

/** A tooltip that lists actions and their keys, one row each. */
function shortcutTip(
  rows: ReadonlyArray<{ readonly label: HTMLElement; readonly keys: ReadonlyArray<ShortcutKey> }>,
): HTMLDivElement {
  const tip = node(
    "div",
    "tip",
    ...rows.flatMap(({ label, keys }) => [label, keyCaps("keys", keys)]),
  );
  tip.setAttribute("aria-hidden", "true");
  return tip;
}

/** Writes only on change: the paint loop calls it every frame. */
function setText(target: HTMLElement, text: string): void {
  if (target.textContent !== text) target.textContent = text;
}

function placeBox(box: HTMLElement, rect: Rect | null): void {
  if (rect === null || rect.width <= 0 || rect.height <= 0) {
    box.style.display = "none";
    return;
  }
  box.style.display = "block";
  box.style.transform = `translate(${rect.x}px, ${rect.y}px)`;
  box.style.width = `${rect.width}px`;
  box.style.height = `${rect.height}px`;
}

function placeAt(badge: HTMLElement, rect: Rect | null, dx: number, dy: number): void {
  if (rect === null || rect.width <= 0 || rect.height <= 0) {
    badge.style.display = "none";
    return;
  }
  badge.style.display = "block";
  badge.style.transform = `translate(${Math.max(4, rect.x + dx)}px, ${Math.max(4, rect.y + dy)}px)`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ---- session ----

function startSession(settings: Settings): () => void {
  // The agent menu and the options page can change it while the overlay is open.
  let outputId: OutputId = settings.output;
  let output = OUTPUTS[outputId];
  const { host, root } = createHost();
  const style = node("style", "");
  style.textContent = OVERLAY_CSS;
  const layer = node("div", "layer");
  const marks = node("div", "");
  const hoverBox = node("div", "box hover");
  const hoverTag = node("div", "tag");
  const marquee = node("div", "box");
  const panel = node("div", "panel");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", `Annotate for ${output.name}`);
  root.append(style, layer, marks, hoverBox, hoverTag, marquee, panel);

  let saved: SavedAnnotation[] = [];
  let draft: Target[] = [];
  let draftComment = "";
  let composer: ComposerMode = { kind: "new" };
  let minimized = false;
  let gesture: Gesture = { kind: "idle" };
  let phase: Phase = { kind: "annotating" };
  let hoverPoint: Point | null = null;
  let nextTargetNumber = 1;
  let nextAnnotationId = 1;
  let frame = 0;
  let captureQueue: Promise<unknown> = Promise.resolve();
  let lastCaptureAt = 0;

  const isPageElement = (candidate: Element) =>
    candidate !== host &&
    candidate !== document.documentElement &&
    candidate !== document.body &&
    candidate.tagName !== "WEB-ANNOTATE-OVERLAY";
  const pick = (point: Point) =>
    pickElementAtPoint(document, point, (candidate) => !isPageElement(candidate));
  const editingAnnotation = (): SavedAnnotation | null => {
    const mode = composer;
    if (mode.kind !== "editing") return null;
    return saved.find((annotation) => annotation.id === mode.id) ?? null;
  };
  const copyTotal = () => saved.length + (draft.length > 0 ? 1 : 0);

  // ---- panel ----
  // Built once. State changes update its parts in place, so adding, editing or removing an
  // annotation does not redraw the panel, and the comment box keeps its focus and caret.

  const selectorLine = (selector: string): HTMLSpanElement => {
    const line = node("span", "selector");
    line.dataset.selector = selector;
    line.title = selector;
    return line;
  };

  const thumbnailShot = (annotation: SavedAnnotation, number: number): HTMLDivElement => {
    const shot = node("div", "shot");
    if (annotation.thumbnail.kind === "ready") {
      const image = node("img", "");
      image.src = annotation.thumbnail.url;
      image.alt = "";
      shot.append(image);
    }
    shot.append(node("span", "num", String(number)));
    return shot;
  };

  // Header.
  const count = node("span", "count");
  const copyLabel = node("span", "");
  const copyButton = node("button", "primary push", icon("copy"), copyLabel);
  copyButton.type = "button";
  withShortcut(copyButton, COPY_SHORTCUT);
  copyButton.addEventListener("click", copy);
  const foldButton = button("icon", "Minimize the panel", {
    icon: "minimize",
    text: false,
    title: `Minimize or open the panel (${shortcutText(MINIMIZE_SHORTCUT)})`,
  });
  foldButton.addEventListener("click", toggleMinimized);
  const closeButton = button("icon", "Close", {
    icon: "close",
    text: false,
    title: `Close (${shortcutText(CLOSE_SHORTCUT)})`,
  });
  const foldTipLabel = node("span", "", "Minimize");
  const toolsTip = shortcutTip([
    { label: foldTipLabel, keys: MINIMIZE_SHORTCUT },
    { label: node("span", "", "Close"), keys: CLOSE_SHORTCUT },
  ]);
  closeButton.addEventListener("click", close);
  // The agent menu: the title names the agent that Copy writes for; the menu changes it or opens
  // the options page.
  const agentLabel = node("span", "");
  const agentButton = node("button", "agent", agentLabel, icon("chevronDown"));
  agentButton.type = "button";
  agentButton.setAttribute("aria-haspopup", "menu");
  agentButton.setAttribute("aria-expanded", "false");
  const agentItems = OUTPUT_IDS.map((id) => {
    const logo = node("img", "logo");
    // The manifest lists the logos as web-accessible, so the page loads them; `use_dynamic_url`
    // keeps that from telling pages the extension is installed.
    logo.src = chrome.runtime.getURL(OUTPUTS[id].icon);
    logo.alt = "";
    const item = node("button", "item", logo, OUTPUTS[id].name, icon("check"));
    item.type = "button";
    item.setAttribute("role", "menuitemradio");
    item.addEventListener("click", () => chooseOutput(id));
    return { id, item };
  });
  const settingsItem = node("button", "item more", icon("settings"), "All settings");
  settingsItem.type = "button";
  settingsItem.setAttribute("role", "menuitem");
  settingsItem.addEventListener("click", () => {
    setMenuOpen(false);
    void Effect.runPromise(
      openOptionsPage.pipe(
        Effect.catchTag("OpenOptionsError", ({ message }) =>
          Effect.sync(() => showToast(message, "error")),
        ),
      ),
    );
  });
  const menu = node(
    "div",
    "menu",
    ...agentItems.map(({ item }) => item),
    node("hr", ""),
    settingsItem,
  );
  menu.setAttribute("role", "menu");
  menu.hidden = true;
  let menuOpen = false;
  agentButton.addEventListener("click", () => setMenuOpen(!menuOpen));
  const agent = node("span", "agent-menu", agentButton, menu);

  const header = node(
    "header",
    "",
    icon("note"),
    agent,
    count,
    copyButton,
    node("span", "tools", foldButton, closeButton, toolsTip),
  );

  // Saved list: one row per annotation, keyed by its id.
  interface RowParts {
    readonly row: HTMLDivElement;
    readonly shot: HTMLDivElement;
    readonly num: HTMLSpanElement;
    readonly note: HTMLSpanElement;
    thumbnail: Thumbnail["kind"];
  }
  const list = node("div", "list");
  const rows = new Map<number, RowParts>();
  const findSaved = (id: number) => saved.find((annotation) => annotation.id === id) ?? null;

  const buildRow = (annotation: SavedAnnotation): RowParts => {
    const num = node("span", "num");
    const shot = node("div", "shot", num);
    const note = node("span", "note");
    const row = node(
      "div",
      "row enter",
      shot,
      node("div", "text", selectorLine(targetsSelector(annotation.targets)), note),
    );
    row.tabIndex = 0;
    row.setAttribute("role", "button");
    row.addEventListener("click", () => startEditing(annotation.id));
    row.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        startEditing(annotation.id);
      }
    });
    row.addEventListener("animationend", () => row.classList.remove("enter"));
    const focusPins = (focused: boolean) => {
      const current = findSaved(annotation.id);
      if (current !== null) setFocus(current, focused);
    };
    row.addEventListener("pointerenter", () => focusPins(true));
    row.addEventListener("pointerleave", () => focusPins(false));
    return { row, shot, num, note, thumbnail: "pending" };
  };

  const syncList = (editing: SavedAnnotation | null) => {
    const live = new Set(saved.map((annotation) => annotation.id));
    for (const [id, parts] of rows) {
      if (live.has(id)) continue;
      parts.row.remove();
      rows.delete(id);
    }
    let added = false;
    saved.forEach((annotation, index) => {
      let parts = rows.get(annotation.id);
      if (parts === undefined) {
        parts = buildRow(annotation);
        rows.set(annotation.id, parts);
        list.append(parts.row);
        added = true;
      }
      const note = annotation.comment.trim();
      setText(parts.num, String(index + 1));
      setText(parts.note, note || "No comment");
      parts.note.classList.toggle("empty", !note);
      parts.row.classList.toggle("active", editing?.id === annotation.id);
      parts.row.setAttribute("aria-label", `Edit annotation ${index + 1}`);
      if (parts.thumbnail !== annotation.thumbnail.kind) {
        parts.thumbnail = annotation.thumbnail.kind;
        if (annotation.thumbnail.kind === "ready") {
          const image = node("img", "");
          image.src = annotation.thumbnail.url;
          image.alt = "";
          parts.shot.prepend(image);
        }
      }
    });
    if (added) list.scrollTop = list.scrollHeight;
  };

  // Composer: the parts for a new annotation and for an edit are both built; one is hidden.
  const slotNum = node("span", "num");
  const slot = node("div", "shot slot", slotNum);
  slot.title = "The screenshot is taken when you add it";
  const shotHolder = node("div", "shot-holder", slot);
  const targetTitle = node("span", "");
  const targetSelector = selectorLine("");
  const targetHint = node("span", "hint", "Shift-click adds more.");
  const textarea = node("textarea", "");
  textarea.placeholder = "What should change here?";
  textarea.setAttribute("aria-label", "Comment");
  textarea.addEventListener("input", () => {
    if (composer.kind === "new") draftComment = textarea.value;
  });

  const clearButton = button("plain", "Clear", {
    title: `Clear the selection and the comment (${shortcutText(CLEAR_SHORTCUT)})`,
  });
  withShortcut(clearButton, CLEAR_SHORTCUT);
  clearButton.addEventListener("click", clearDraft);
  const addButton = button("push", "Add another", {
    icon: "plus",
    title: `Save this annotation and start the next one (${shortcutText(ADD_SHORTCUT)})`,
  });
  withShortcut(addButton, ADD_SHORTCUT);
  addButton.addEventListener("click", addAnother);
  const newBar = node("div", "bar", clearButton, addButton);

  const removeButton = button("icon", "Remove annotation", { icon: "trash", text: false });
  removeButton.addEventListener("click", () => {
    const editing = editingAnnotation();
    if (editing !== null) removeSaved(editing);
  });
  const cancelButton = button("plain push", "Cancel", {});
  cancelButton.addEventListener("click", stopEditing);
  const saveButton = button("primary", "Save", { title: `Save (${shortcutText(ADD_SHORTCUT)})` });
  withShortcut(saveButton, ADD_SHORTCUT);
  saveButton.addEventListener("click", saveEdit);
  const editBar = node("div", "bar", removeButton, cancelButton, saveButton);

  const composerView = node(
    "div",
    "composer",
    node("div", "line", shotHolder, node("div", "target", targetTitle, targetSelector, targetHint)),
    node("div", "field", textarea, newBar, editBar),
  );
  panel.append(header, list, composerView);

  /** The edit the composer shows ("new" or an id), so the comment loads only when it changes. */
  let shownEdit: number | "new" = "new";
  let shownShot = "";

  const syncComposer = (editing: SavedAnnotation | null) => {
    const edit = editing === null ? "new" : editing.id;
    if (edit !== shownEdit) {
      shownEdit = edit;
      textarea.value = editing === null ? draftComment : editing.comment;
    }
    newBar.hidden = editing !== null;
    editBar.hidden = editing === null;
    if (editing !== null) {
      const number = saved.indexOf(editing) + 1;
      const shotKey = `${editing.id}:${number}:${editing.thumbnail.kind}`;
      if (shotKey !== shownShot) {
        shownShot = shotKey;
        shotHolder.replaceChildren(thumbnailShot(editing, number));
      }
      setText(targetTitle, `Editing annotation ${number}`);
      targetSelector.dataset.selector = targetsSelector(editing.targets);
      targetSelector.hidden = false;
      targetHint.hidden = true;
      return;
    }
    if (shownShot !== "") {
      shownShot = "";
      shotHolder.replaceChildren(slot);
    }
    setText(slotNum, String(saved.length + 1));
    const selector = targetsSelector(draft);
    setText(
      targetTitle,
      draft.length > 0 ? `${describeTargets(draft)} selected` : "Select an element or drag an area",
    );
    targetSelector.dataset.selector = selector;
    targetSelector.title = selector;
    targetSelector.hidden = draft.length === 0;
    targetHint.hidden = draft.length > 0;
  };

  /** Brings every part of the panel in line with the state. Cheap; call it after any change. */
  function syncPanel(): void {
    const editing = editingAnnotation();
    const total = copyTotal();
    const copyText = total > 1 ? `Copy all ${total}` : "Copy";
    setText(count, String(saved.length));
    setText(copyLabel, copyText);
    copyButton.setAttribute("aria-label", copyText);
    copyButton.disabled = total === 0 || phase.kind !== "annotating";
    panel.classList.toggle("minimized", minimized);
    const foldLabel = minimized ? "Open the panel" : "Minimize the panel";
    if (foldButton.getAttribute("aria-label") !== foldLabel) {
      foldButton.setAttribute("aria-label", foldLabel);
      foldButton.replaceChildren(icon(minimized ? "expand" : "minimize"));
      setText(foldTipLabel, minimized ? "Open" : "Minimize");
    }
    layer.classList.toggle("paused", editing !== null);
    if (minimized) return;
    syncList(editing);
    syncComposer(editing);
    fitSelectors(panel);
  }

  const focusComment = () => {
    if (minimized) return;
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  };

  // ---- screenshots ----

  /**
   * The overlay parts to hide for a crop: the hover box and the marquee, and the panel only when
   * it covers the crop. The outlines and pins stay, so the screenshot shows what was marked and
   * adding an annotation does not blink.
   */
  const overlayPartsOver = (crop: Rect | null): HTMLElement[] => {
    const parts: HTMLElement[] = [hoverBox, hoverTag, marquee];
    const box = panel.getBoundingClientRect();
    const covers =
      crop === null ||
      (box.left < crop.x + crop.width &&
        box.right > crop.x &&
        box.top < crop.y + crop.height &&
        box.bottom > crop.y);
    if (covers) parts.push(panel);
    return parts;
  };

  /** Crops are taken one at a time and spaced for Chrome's limit. */
  const captureTargets = (
    targets: ReadonlyArray<Target>,
    after: "restore" | "stay-hidden",
  ): Promise<Shot> => {
    const crop = clipToViewport(unionRect(targets.map(targetRect), SCREENSHOT_PADDING_PX));
    const run = captureQueue.then(async () => {
      const wait = lastCaptureAt + CAPTURE_SPACING_MS - Date.now();
      if (wait > 0) await delay(wait);
      const hidden = overlayPartsOver(crop);
      for (const part of hidden) part.style.visibility = "hidden";
      await nextFrame();
      await nextFrame();
      const shot = await Effect.runPromise(captureCrop(crop));
      lastCaptureAt = Date.now();
      if (after === "restore") for (const part of hidden) part.style.visibility = "";
      return shot;
    });
    captureQueue = run;
    return run;
  };

  const releaseAnnotation = (annotation: SavedAnnotation) => {
    void annotation.shot.then((shot) => {
      if (shot.kind === "captured") shot.image.close();
    });
    if (annotation.thumbnail.kind === "ready") URL.revokeObjectURL(annotation.thumbnail.url);
  };

  // ---- targets ----

  const removeTarget = (target: Target) => {
    target.outline.remove();
    if (target.kind === "element") {
      target.label.remove();
      target.element.removeAttribute(PAGE_TARGET_ATTRIBUTE);
    }
  };

  const updateDraft = (next: Target[]) => {
    draft = next;
    syncPanel();
    focusComment();
  };

  function clearDraft(): void {
    for (const target of draft) removeTarget(target);
    draftComment = "";
    textarea.value = "";
    updateDraft([]);
  }

  const selectElement = (picked: Element, additive: boolean) => {
    const existing = draft.find((target) => target.kind === "element" && target.element === picked);
    if (additive && existing) {
      removeTarget(existing);
      updateDraft(draft.filter((target) => target !== existing));
      return;
    }
    if (!additive) for (const target of draft) removeTarget(target);
    const outline = node("div", "box");
    const label = node("div", "tag");
    marks.append(outline, label);
    const target: Target = {
      kind: "element",
      id: `element-${nextTargetNumber++}`,
      element: picked,
      path: cssPath(picked),
      details: captureElementDetails(picked),
      outline,
      label,
    };
    updateDraft(additive ? [...draft, target] : [target]);
  };

  const addRegion = (rect: Rect, additive: boolean) => {
    if (!additive) for (const target of draft) removeTarget(target);
    const outline = node("div", "box");
    marks.append(outline);
    const target: Target = {
      kind: "region",
      id: `region-${nextTargetNumber++}`,
      documentRect: { ...rect, x: rect.x + window.scrollX, y: rect.y + window.scrollY },
      outline,
    };
    updateDraft(additive ? [...draft, target] : [target]);
  };

  // ---- saved annotations ----

  const setFocus = (annotation: SavedAnnotation, focused: boolean) => {
    annotation.pin.classList.toggle("focus", focused);
    for (const target of annotation.targets) target.outline.classList.toggle("focus", focused);
  };

  const replaceSaved = (id: number, change: (annotation: SavedAnnotation) => SavedAnnotation) => {
    saved = saved.map((annotation) => (annotation.id === id ? change(annotation) : annotation));
  };

  function removeSaved(annotation: SavedAnnotation): void {
    for (const target of annotation.targets) removeTarget(target);
    annotation.pin.remove();
    releaseAnnotation(annotation);
    saved = saved.filter((entry) => entry.id !== annotation.id);
    composer = { kind: "new" };
    syncPanel();
    focusComment();
  }

  /** Shows `id` as the agent that Copy writes for: the title, the menu check and the labels. */
  function applyOutput(id: OutputId): void {
    outputId = id;
    output = OUTPUTS[id];
    setText(agentLabel, output.name);
    agentButton.setAttribute(
      "aria-label",
      `Copy for ${output.name}. Change the agent or the settings.`,
    );
    panel.setAttribute("aria-label", `Annotate for ${output.name}`);
    copyButton.title = `Copy for ${output.destination} (${shortcutText(COPY_SHORTCUT)})`;
    for (const { id: itemId, item } of agentItems) {
      item.setAttribute("aria-checked", String(itemId === id));
    }
  }

  function chooseOutput(id: OutputId): void {
    setMenuOpen(false);
    if (id === outputId) return;
    applyOutput(id);
    void Effect.runPromise(
      saveSettings({ output: id }).pipe(
        Effect.catchTag("StorageError", () =>
          Effect.sync(() =>
            showToast(
              `${OUTPUTS[id].name} is used until you close this. It was not saved.`,
              "warning",
            ),
          ),
        ),
      ),
    );
  }

  function setMenuOpen(open: boolean): void {
    menuOpen = open;
    menu.hidden = !open;
    agentButton.setAttribute("aria-expanded", String(open));
    agentButton.classList.toggle("open", open);
    if (open) agentItems.find(({ id }) => id === outputId)?.item.focus();
  }

  // A press outside the menu closes it.
  const onRootPointerDown = (event: Event) => {
    if (menuOpen && !event.composedPath().includes(agent)) setMenuOpen(false);
  };

  function toggleMinimized(): void {
    minimized = !minimized;
    syncPanel();
    focusComment();
  }

  function startEditing(id: number): void {
    if (phase.kind !== "annotating") return;
    composer = { kind: "editing", id };
    minimized = false;
    syncPanel();
    focusComment();
  }

  function stopEditing(): void {
    composer = { kind: "new" };
    syncPanel();
    focusComment();
  }

  function saveEdit(): void {
    const editing = editingAnnotation();
    if (editing === null) return;
    const comment = textarea.value;
    replaceSaved(editing.id, (annotation) => ({ ...annotation, comment }));
    stopEditing();
  }

  /** Turns the draft into a numbered pin and a list row, and starts an empty draft. */
  function addAnother(): void {
    if (phase.kind !== "annotating" || draft.length === 0 || composer.kind !== "new") return;
    const targets = draft;
    const id = nextAnnotationId++;
    const shot = captureTargets(targets, "restore");
    for (const target of targets) {
      target.outline.classList.add("saved");
      if (target.kind === "element") target.label.remove();
    }
    const pin = node("div", "pin");
    marks.append(pin);
    saved = [
      ...saved,
      { id, targets, comment: draftComment, shot, thumbnail: { kind: "pending" }, pin },
    ];
    void shot
      .then((captured) => Effect.runPromise(shotObjectUrl(captured)))
      .then((url): Thumbnail => (url === null ? { kind: "missing" } : { kind: "ready", url }))
      .then((thumb) => {
        if (!saved.some((annotation) => annotation.id === id)) {
          if (thumb.kind === "ready") URL.revokeObjectURL(thumb.url);
          return;
        }
        replaceSaved(id, (annotation) => ({ ...annotation, thumbnail: thumb }));
        if (phase.kind === "annotating") syncPanel();
      });
    draft = [];
    draftComment = "";
    textarea.value = "";
    syncPanel();
    focusComment();
  }

  // ---- paint ----

  // One loop keeps outlines and pins on their targets through scrolling, layout and animation.
  const paint = () => {
    for (const target of draft) {
      const rect =
        target.kind === "region" || target.element.isConnected ? targetRect(target) : null;
      placeBox(target.outline, rect);
      if (target.kind === "element") {
        setText(target.label, describeElement(target.element));
        placeAt(target.label, rect, 0, -20);
      }
    }
    saved.forEach((annotation, index) => {
      const rects: Rect[] = [];
      for (const target of annotation.targets) {
        const connected = target.kind === "region" || target.element.isConnected;
        const rect = connected ? targetRect(target) : null;
        placeBox(target.outline, rect);
        if (rect !== null) rects.push(rect);
      }
      setText(annotation.pin, String(index + 1));
      placeAt(annotation.pin, unionRect(rects, 0), -2, -24);
    });

    const hovered =
      gesture.kind === "idle" && hoverPoint !== null && composer.kind === "new"
        ? pick(hoverPoint)
        : null;
    const hoverRect = hovered ? viewportRect(hovered) : null;
    placeBox(hoverBox, hoverRect);
    setText(hoverTag, hovered ? describeElement(hovered) : "");
    placeAt(hoverTag, hoverRect, 0, -20);
    addButton.disabled = draft.length === 0 || phase.kind !== "annotating";
    frame = requestAnimationFrame(paint);
  };

  // ---- input ----

  // While a saved annotation is being edited, the page is not selectable.
  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || phase.kind !== "annotating" || composer.kind !== "new") return;
    event.preventDefault();
    layer.setPointerCapture(event.pointerId);
    gesture = {
      kind: "pressing",
      start: { x: event.clientX, y: event.clientY },
      additive: event.shiftKey,
    };
  };

  const onPointerMove = (event: PointerEvent) => {
    const point = { x: event.clientX, y: event.clientY };
    hoverPoint = point;
    if (gesture.kind === "idle") return;
    const moved = Math.hypot(point.x - gesture.start.x, point.y - gesture.start.y);
    if (gesture.kind === "pressing" && moved >= DRAG_THRESHOLD_PX) {
      gesture = { kind: "dragging", start: gesture.start, additive: gesture.additive };
    }
    placeBox(marquee, gesture.kind === "dragging" ? normalizeRect(gesture.start, point) : null);
  };

  const onPointerUp = (event: PointerEvent) => {
    const point = { x: event.clientX, y: event.clientY };
    const ended = gesture;
    gesture = { kind: "idle" };
    placeBox(marquee, null);
    switch (ended.kind) {
      case "idle":
        return;
      case "pressing": {
        const picked = pick(point);
        if (picked) selectElement(picked, ended.additive);
        return;
      }
      case "dragging": {
        const rect = normalizeRect(ended.start, point);
        if (rect.width >= MIN_REGION_PX && rect.height >= MIN_REGION_PX) {
          addRegion(rect, ended.additive);
        }
        return;
      }
    }
  };

  const onPointerLeave = () => {
    hoverPoint = null;
  };

  // Wheel over the layer must still scroll the page, so only presses and clicks are kept from it.
  const swallow = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };

  // Holding the shortcut modifier shows the shortcuts on the buttons.
  const showHints = (shown: boolean) => panel.classList.toggle("hints", shown);
  const onModifierKey = (event: KeyboardEvent) => showHints(IS_MAC ? event.metaKey : event.ctrlKey);
  // The key-up is lost when the window loses focus with the key held (Cmd+Tab).
  const hideHints = () => showHints(false);

  // Keys typed into the panel must not reach the page's own shortcuts.
  const isolateKey = (event: Event) => event.stopPropagation();

  const onWindowKeyDown = (event: KeyboardEvent) => {
    if (phase.kind !== "annotating") return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      // Esc steps back one level: the menu, the edit, then the selection, then the whole overlay.
      if (menuOpen) {
        setMenuOpen(false);
        agentButton.focus();
      } else if (composer.kind === "editing") stopEditing();
      else if (draft.length > 0 || draftComment.trim()) clearDraft();
      else close();
      return;
    }
    if (!(event.metaKey || event.ctrlKey)) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      if (composer.kind === "editing") saveEdit();
      else addAnother();
    } else if (event.code === "KeyC" && event.shiftKey) {
      // `code`, not `key`: the physical key, on any keyboard layout.
      event.preventDefault();
      event.stopPropagation();
      copy();
    } else if (event.key === "Backspace" && !event.shiftKey && composer.kind !== "editing") {
      // Replaces the text field's own Cmd+Backspace (delete to line start): Clear empties it anyway.
      event.preventDefault();
      event.stopPropagation();
      clearDraft();
    } else if (event.code === "Period" && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      toggleMinimized();
    }
  };

  // ---- lifecycle ----

  const teardown = () => {
    cancelAnimationFrame(frame);
    window.removeEventListener("keydown", onWindowKeyDown, true);
    window.removeEventListener("keydown", onModifierKey, true);
    window.removeEventListener("keyup", onModifierKey, true);
    window.removeEventListener("blur", hideHints);
    root.removeEventListener("pointerdown", onRootPointerDown, true);
    stopWatchingSettings();
    host.remove();
    for (const target of [...draft, ...saved.flatMap((annotation) => annotation.targets)]) {
      if (target.kind === "element") target.element.removeAttribute(PAGE_TARGET_ATTRIBUTE);
    }
    for (const annotation of saved) releaseAnnotation(annotation);
    if (Reflect.get(globalThis, ACTIVE_SESSION) === close) {
      Reflect.deleteProperty(globalThis, ACTIVE_SESSION);
    }
  };

  function close(): void {
    if (phase.kind === "copying") return;
    teardown();
  }

  /**
   * Must run inside the click or key handler: `clipboard.write` needs the user activation, so
   * the item takes promises and Chrome waits for the screenshots and element details.
   */
  function copy(): void {
    if (phase.kind !== "annotating") return;
    // An open edit is part of what the user sees, so it is copied as typed.
    const editing = editingAnnotation();
    if (editing !== null) {
      const comment = textarea.value;
      replaceSaved(editing.id, (annotation) => ({ ...annotation, comment }));
    }
    const entries = [
      ...saved.map(({ targets, comment, shot }) => ({ targets, comment, shot })),
      ...(draft.length > 0
        ? [{ targets: draft, comment: draftComment, shot: captureTargets(draft, "stay-hidden") }]
        : []),
    ];
    if (entries.length === 0) return;
    phase = { kind: "copying" };
    // The outlines stay until teardown, so the draft's crop shows them like the saved ones.
    for (const part of [panel, hoverBox, hoverTag, marquee]) part.style.visibility = "hidden";
    const numbered = entries.length > 1;
    const marker = (index: number) => (numbered ? index + 1 : null);

    const drafts = Promise.all(
      entries.map(async (entry, index): Promise<AnnotationDraft> => {
        const elements = await Promise.all(
          entry.targets.flatMap((target) =>
            target.kind === "element"
              ? [target.details.then((details) => ({ id: target.id, details }))]
              : [],
          ),
        );
        return {
          id: crypto.randomUUID(),
          pageUrl: location.href,
          pageTitle: document.title.trim() || null,
          comment: entry.comment,
          elements,
          regionCount: entry.targets.filter((target) => target.kind === "region").length,
          marker: marker(index),
        };
      }),
    );

    const shots = Promise.all(entries.map((entry) => entry.shot));
    const image = shots.then((list) =>
      Effect.runPromise(composeShots(list.map((shot, index) => ({ marker: marker(index), shot })))),
    );
    const payload = output.copy({ drafts, image });

    // The bitmaps, thumbnails and page-world markers go once the image no longer needs them.
    void image
      .catch(() => undefined)
      .finally(() => {
        for (const entry of entries) {
          void entry.shot.then((shot) => {
            if (shot.kind === "captured") shot.image.close();
          });
        }
        teardown();
      });

    const noun = entries.length === 1 ? "Annotation" : `${entries.length} annotations`;
    const missing = shots.then((list) => {
      const failed = list.flatMap((shot, index) =>
        shot.kind === "failed" ? [numbered ? `${index + 1}: ${shot.reason}` : shot.reason] : [],
      );
      return failed.length > 0 ? ` No screenshot for ${failed.join("; ")}` : "";
    });

    navigator.clipboard.write([payload.item(image)]).then(
      async () => {
        const gaps = (await missing) + (await payload.note);
        showToast(
          `${noun} copied. Paste into ${output.destination}.${gaps}`,
          gaps ? "warning" : "success",
        );
      },
      async (imageError: unknown) => {
        const reason = await image.then(
          () => `Chrome did not accept the image (${errorText(imageError)}).`,
          (screenshotError: unknown) => `No screenshot: ${errorText(screenshotError)}`,
        );
        try {
          await navigator.clipboard.write([payload.item(null)]);
          showToast(`${noun} copied without the screenshot. ${reason}`, "warning");
        } catch (textError: unknown) {
          showToast(`Copy failed: ${errorText(textError)}`, "error");
        }
      },
    );
  }

  layer.addEventListener("pointerdown", onPointerDown);
  layer.addEventListener("pointermove", onPointerMove);
  layer.addEventListener("pointerup", onPointerUp);
  layer.addEventListener("pointerleave", onPointerLeave);
  layer.addEventListener("mousedown", swallow);
  layer.addEventListener("click", swallow);
  layer.addEventListener("contextmenu", swallow);
  for (const type of ["keydown", "keyup", "keypress"]) panel.addEventListener(type, isolateKey);
  window.addEventListener("keydown", onWindowKeyDown, true);
  window.addEventListener("keydown", onModifierKey, true);
  window.addEventListener("keyup", onModifierKey, true);
  window.addEventListener("blur", hideHints);
  root.addEventListener("pointerdown", onRootPointerDown, true);
  applyOutput(outputId);
  // A change on the options page or in another tab shows here at once.
  const stopWatchingSettings = watchSettings((next) => applyOutput(next.output));

  document.documentElement.append(host);
  syncPanel();
  focusComment();
  frame = requestAnimationFrame(paint);
  return close;
}

// A second run of this script (toolbar button or shortcut again) closes the open overlay.
// A run while the settings still load does nothing.
const active: unknown = Reflect.get(globalThis, ACTIVE_SESSION);
if (typeof active === "function") {
  active();
} else if (active !== STARTING) {
  Reflect.set(globalThis, ACTIVE_SESSION, STARTING);
  void Effect.runPromise(loadSettings).then((settings) =>
    Reflect.set(globalThis, ACTIVE_SESSION, startSession(settings)),
  );
}
