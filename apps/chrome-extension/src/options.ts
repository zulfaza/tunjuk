/**
 * The options page: picks the output (see `outputs/index.ts`). Each change is saved at once to
 * `chrome.storage.sync`; open overlays and this page follow changes made elsewhere.
 */

import * as Effect from "effect/Effect";

import { OUTPUT_IDS, OUTPUTS, type OutputId } from "./outputs/index.ts";
import { loadSettings, saveSettings, watchSettings } from "./settings.ts";

const fieldset = document.querySelector("fieldset");
const status = document.querySelector("output");

/** Lucide `check`, as the panel's agent menu draws it. */
function checkIcon(): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M20 6 9 17l-5-5");
  svg.append(path);
  return svg;
}

const render = Effect.gen(function* () {
  if (fieldset === null || status === null) return;
  const settings = yield* loadSettings;
  const inputs = OUTPUT_IDS.map((id) => {
    const output = OUTPUTS[id];
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "output";
    input.value = id;
    input.checked = id === settings.output;
    input.addEventListener("change", () => {
      void Effect.runPromise(
        saveSettings({ ...settings, output: id }).pipe(
          Effect.match({
            onSuccess: () => `Saved. Annotations now copy for ${output.name}.`,
            onFailure: () => "Not saved. Try again.",
          }),
        ),
      ).then((message) => {
        status.textContent = message;
      });
    });
    const logo = document.createElement("img");
    logo.className = "logo";
    logo.src = output.icon;
    logo.alt = "";
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = output.name;
    const description = document.createElement("small");
    description.textContent = output.description;
    const label = document.createElement("label");
    label.append(input, logo, name, checkIcon(), description);
    fieldset.append(label);
    return { id, input };
  });
  // A choice made in the panel shows here at once.
  const show = (current: OutputId) => {
    for (const { id, input } of inputs) input.checked = id === current;
  };
  watchSettings((next) => show(next.output));
});

Effect.runFork(render);
