# Tunjuk privacy policy

Effective 15 December 2026. This policy covers the Tunjuk Chrome extension.

Tunjuk lets you mark parts of a web page and copy your comments and page details for a coding agent. You do not need a Tunjuk account. The developer does not operate a server that receives your annotations.

## What Tunjuk reads

- When you start Tunjuk, it runs on the active tab. It uses pointer and keyboard input to highlight elements, select areas and process shortcuts.
- For an annotation, Tunjuk reads the page title, full URL, selection coordinates and your comment. For selected elements, it can also read text, HTML, CSS, selectors, React component names and source file locations.
- When you add or copy an annotation, Chrome captures the visible tab. Tunjuk crops the image in memory. The crop can include nearby content and the space between selections.

URLs, HTML and images can contain private information. Check the page and your selection before you copy. Avoid passwords, access tokens and confidential information.

## Where the data goes

- Tunjuk processes annotations in the browser. The page script and extension exchange element details through page events. Scripts on that page can observe these events.
- On some Next.js pages, the bundled React tool can ask the site's own development server to locate source code. This request can include file paths, function names, line numbers and column numbers. It does not include your comments or screenshots.
- When you select Copy, Tunjuk writes the result to the system clipboard. For T3 Code, this can include formatted annotations and an image. For Codex, Claude Code and opencode, the prompt can include the full local path to a saved screenshot. That path can contain your computer username.
- Tunjuk does not submit prompts to an agent. You choose where to paste. The receiving application can read the pasted data and may access the screenshot at the supplied path. Its own privacy policy applies.
- Tunjuk stores your agent choice in Chrome's synced extension storage. Chrome can sync this preference across signed-in browsers. Tunjuk does not sync annotations through this setting.

## Retention and removal

- Closing the annotation panel or reloading the page clears the active session. Minimizing the panel keeps it open.
- Clipboard content can remain in your operating system, clipboard history or synced devices. Clear it with your system controls.
- For Codex, Claude Code and opencode, Tunjuk saves PNG files in the tunjuk folder under your download directory. It removes its own entry from Chrome's download list after the download completes. The file stays on disk until you delete it. Removing the extension does not remove these files.
- Change the agent in the panel or extension options. Removing the extension clears its local extension storage.

## Limited use

Tunjuk uses data only to provide the annotation and copy features described here. The developer does not sell user data, use it for advertising, track browsing across sites or use it to assess creditworthiness. Tunjuk follows the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data), including its Limited Use requirements.

## Contact

For privacy questions, [open an issue in the Tunjuk project](https://github.com/zulfaza/tunjuk/issues/new). Issues are public. Do not include private page content, credentials or screenshots.
