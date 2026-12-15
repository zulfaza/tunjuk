# Web Annotate

A Chrome MV3 extension. It lets you annotate any page and paste the result into a coding agent: T3 Code (the same as T3's built-in browser annotation), Claude Code, Codex or opencode.

## Build

```sh
pnpm install                                   # at the repo root
pnpm --filter @web-annotate/chrome-extension build   # writes dist/
pnpm --filter @web-annotate/chrome-extension watch   # rebuilds on change
pnpm typecheck                                 # at the repo root
pnpm fmt                                       # at the repo root
```

## Load unpacked

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select the `apps/chrome-extension/dist/` folder.
4. After a rebuild, click the reload icon on the extension card, then reload the page.

## Use

- Start: click the toolbar button, or press **Option+Shift+A** (Alt+Shift+A on Windows/Linux). Change the shortcut at `chrome://extensions/shortcuts`. Start again to close.
- Click an element to select it. Shift-click adds or removes more elements.
- Drag to mark an area. Shift-drag adds the area to the selection.
- Type a comment, then click **Copy** (or press Cmd/Ctrl+Shift+C).
- To annotate more things, click **Add another** (or press Cmd/Ctrl+Enter). The annotation becomes a numbered pin on the page and a row with its screenshot in the panel, and a new annotation starts. **Copy all N** copies them all in one paste.
- Click a row to edit its comment. **Save** (Cmd/Ctrl+Enter) keeps the change, the bin removes the annotation. While you edit, the page cannot be selected.
- Hold Cmd (Ctrl on Windows/Linux) to see the shortcuts. **Copy**, **Add another**, **Clear** and **Save** show their keys in place of their label. A small tooltip above the header lists the keys for minimize and close.
- Click – in the header (or press Cmd/Ctrl+.) to minimize the panel to one bar. You can still select on the page and copy. The arrow (or Cmd/Ctrl+. again) opens it.
- Esc steps back: first the edit, then the current selection, then it closes the overlay.
- A toast tells you the result.

## Choose the agent

The panel title shows the agent that Copy writes for. Click it to select another agent, or click **All settings** to open the options page. You can also right-click the toolbar button and click **Options**. A change applies at once, also in open overlays. The default is T3 Code.

## Paste into T3

Click the T3 Code composer and press Cmd+V. You get:

- an annotation chip with the comment, the page, and the details of each element (tag, selector, HTML, styles, React component and source file when the page uses React in dev mode);
- the screenshot of the selection as a separate image chip.

With several annotations you get one chip for each ("1. …", "2. …") and one image. The image stacks the screenshot of each annotation, with the same numbers. Each screenshot is taken when you click **Add another**, so you can scroll between annotations.

## Paste into Claude Code, Codex or opencode

A terminal paste carries only text. Copy writes:

- a Markdown prompt with the page, each comment and the details of each element (selector, React component and source file, HTML, styles);
- the screenshot as a PNG in `Downloads/web-annotate/`. The prompt gives its absolute path, and the agent opens the file. The file is removed from Chrome's download list, but stays on disk.

Press Cmd+V in the agent.

- **Claude Code, Codex:** the image is also on the clipboard. Ctrl+V attaches it.
- **opencode:** the clipboard gets text only. When the clipboard has an image, opencode attaches the image and drops the text (in the desktop app on every paste, in the TUI on Ctrl+V).

## How it works

- The background script injects two scripts into the active tab under `activeTab` (no host permissions): `pageWorld.js` in the page's world (React lookup with `react-grab`) and `content.js` in the isolated world (the overlay, in a closed shadow root).
- The screenshot comes from `chrome.tabs.captureVisibleTab`, cropped to the selection.
- The messages between the scripts, the settings and the async steps (capture, crop, save) use [Effect](https://effect.website/): schemas decode every message and the stored settings, and failures are tagged errors. `pageWorld.js` runs in the page's own world and does not include Effect.
- For T3 Code, Copy writes one clipboard item with `text/plain` (a `t3-context://` reference link), `text/html` (the context fragment in `data-t3-context-fragment`, plus an `<img>`), and `image/png`. If Chrome refuses the image, it copies the text and HTML only and shows a warning toast.
- The record shapes in `src/outputs/t3Context.ts` are copies of the t3code contracts. Keep them in step with t3code.

## Add an output

An output is the format that Copy writes for one agent. Each one implements the `Output` interface in `src/outputs/output.ts`: a name, where to paste, a line for the options page, and `copy`, which builds the clipboard item.

1. Add a file in `src/outputs/` that exports an `Output`. For an agent that takes a text paste, `promptWithSavedScreenshot` in `markdownPrompt.ts` gives the Markdown prompt and saves the screenshot; the output decides what else goes on the clipboard. Put the agent's logo in `static/agents/` and set it as `icon`.
2. Add its id to `OUTPUT_IDS` and the output to `OUTPUTS` in `src/outputs/index.ts`. The compiler requires an output for each id.

The options page and the overlay read the registry, so nothing else changes.

## Limits

- Chrome does not run extensions on `chrome://` pages or the Chrome Web Store.
- The screenshot shows only the visible part of the page.
- Elements inside closed shadow roots cannot be selected. Elements inside open shadow roots get no React details.
