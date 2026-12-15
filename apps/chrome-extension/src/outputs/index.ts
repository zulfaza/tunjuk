/**
 * The output registry. Each id is a value the options page offers and `chrome.storage` keeps;
 * the mapped type makes the compiler require an output for every id.
 */

import { claudeCodeOutput } from "./claudeCode.ts";
import { codexOutput } from "./codex.ts";
import { opencodeOutput } from "./opencode.ts";
import type { Output } from "./output.ts";
import { t3CodeOutput } from "./t3Code.ts";

export type { Output } from "./output.ts";

/** In the order the options page shows them. The first is the default. */
export const OUTPUT_IDS = ["t3-code", "claude-code", "codex", "opencode"] as const;
export type OutputId = (typeof OUTPUT_IDS)[number];

export const OUTPUTS: { readonly [Id in OutputId]: Output } = {
  "t3-code": t3CodeOutput,
  "claude-code": claudeCodeOutput,
  codex: codexOutput,
  opencode: opencodeOutput,
};
