/**
 * The user's settings, stored in `chrome.storage.sync` and set on the options page. Stored data
 * is decoded on every read: a missing or unknown value falls back to the default.
 */

import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { OUTPUT_IDS, type OutputId } from "./outputs/index.ts";
import { OPEN_OPTIONS_REQUEST, parseOpenOptionsResponse } from "./protocol.ts";

const DEFAULT_OUTPUT: OutputId = OUTPUT_IDS[0];

const Settings = Schema.Struct({
  /** The output that Copy writes; see `outputs/index.ts`. */
  output: Schema.Literals(OUTPUT_IDS).pipe(
    Schema.withDecodingDefaultType(Effect.succeed(DEFAULT_OUTPUT)),
  ),
});
export type Settings = typeof Settings.Type;

export const DEFAULT_SETTINGS: Settings = { output: DEFAULT_OUTPUT };

export class StorageError extends Data.TaggedError("StorageError")<{ readonly cause: unknown }> {}

const STORAGE_KEYS = ["output"];

/** Never fails: storage that cannot be read or decoded gives the defaults. */
export const loadSettings: Effect.Effect<Settings> = Effect.tryPromise({
  try: () => chrome.storage.sync.get(STORAGE_KEYS),
  catch: (cause) => new StorageError({ cause }),
}).pipe(
  Effect.flatMap(Schema.decodeUnknownEffect(Settings)),
  Effect.orElseSucceed(() => DEFAULT_SETTINGS),
);

export const saveSettings = (settings: Settings): Effect.Effect<void, StorageError> =>
  Effect.tryPromise({
    try: () => chrome.storage.sync.set(Schema.encodeSync(Settings)(settings)),
    catch: (cause) => new StorageError({ cause }),
  });

/**
 * Calls `onChange` with the new settings each time they change in storage, also from another
 * tab or the options page. Returns the function that stops it.
 */
export function watchSettings(onChange: (settings: Settings) => void): () => void {
  const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area !== "sync" || !STORAGE_KEYS.some((key) => key in changes)) return;
    void Effect.runPromise(loadSettings).then(onChange);
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

export class OpenOptionsError extends Data.TaggedError("OpenOptionsError")<{
  readonly message: string;
}> {}

/** Opens the options page through the background: a content script cannot open it. */
export const openOptionsPage: Effect.Effect<void, OpenOptionsError> = Effect.tryPromise({
  try: () => chrome.runtime.sendMessage(OPEN_OPTIONS_REQUEST),
  catch: () => new OpenOptionsError({ message: "The settings page did not open." }),
}).pipe(
  Effect.flatMap((message) => {
    const response = parseOpenOptionsResponse(message);
    return response.ok
      ? Effect.void
      : Effect.fail(new OpenOptionsError({ message: response.error }));
  }),
);
