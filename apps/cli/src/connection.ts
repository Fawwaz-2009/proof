/**
 * Where the CLI talks to and with which key. The URL comes from `--url`,
 * then `APP_URL`, then the one `login` saved last. The key comes from
 * `APP_AGENT_KEY`, then the one `login` saved for that URL. Saved keys live
 * in one JSON file readable by its owner only (0600, in a 0700 directory):
 * `$APP_CLI_CONFIG`, or `$XDG_CONFIG_HOME/app-cli/config.json`, or
 * `~/.config/app-cli/config.json`. The key itself is never printed.
 */
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import { AppApi } from "@app/backend/contract";
import { CliFailure } from "./errors.ts";

const SavedConfig = Schema.Struct({
  url: Schema.optional(Schema.String),
  keys: Schema.Record(Schema.String, Schema.String),
});
type SavedConfig = typeof SavedConfig.Type;
const SavedConfigJson = Schema.fromJsonString(SavedConfig);

export const configPath = Effect.gen(function* () {
  const path = yield* Path.Path;
  const explicit = yield* Config.option(Config.String("APP_CLI_CONFIG"));
  if (Option.isSome(explicit)) return explicit.value;
  const xdg = yield* Config.option(Config.String("XDG_CONFIG_HOME"));
  const home = yield* Config.String("HOME").pipe(Config.withDefault(""));
  return path.join(
    Option.getOrElse(xdg, () => path.join(home, ".config")),
    "app-cli",
    "config.json",
  );
}).pipe(Effect.orDie);

const readSaved = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* configPath;
  if (!(yield* fs.exists(file).pipe(Effect.orDie))) return { keys: {} } satisfies SavedConfig;
  const text = yield* fs.readFileString(file).pipe(Effect.orDie);
  return yield* Schema.decodeEffect(SavedConfigJson)(text).pipe(
    Effect.mapError(() => new CliFailure({ exitCode: 1, message: `${file} is not a config this CLI wrote. Delete it and run login again.` })),
  );
});

const writeSaved = (saved: SavedConfig) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = yield* configPath;
    yield* fs.makeDirectory(path.dirname(file), { recursive: true, mode: 0o700 });
    yield* fs.writeFileString(file, `${yield* Schema.encodeEffect(SavedConfigJson)(saved)}\n`, { mode: 0o600 });
    // writeFile's mode only applies to new files: tighten an existing one too.
    yield* fs.chmod(file, 0o600);
    return file;
  }).pipe(Effect.orDie);

/** Hosts where plain http is fine: the key never leaves the machine. */
const isLoopback = (hostname: string) => hostname === "localhost" || hostname.endsWith(".localhost") || hostname === "127.0.0.1" || hostname === "[::1]";

/**
 * A base URL: an https origin, or http on a loopback host (local dev), with
 * no credentials; anything after the origin is dropped. Plain http to
 * anywhere else would send the key across the network in the clear. The
 * bad input is never echoed, since it may hold a secret.
 */
const parseUrl = (input: string) => {
  const url = URL.canParse(input) ? new URL(input) : undefined;
  const secure = url !== undefined && (url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url.hostname)));
  return secure && url.username === "" && url.password === ""
    ? Effect.succeed(new URL(url.origin))
    : Effect.fail(new CliFailure({ exitCode: 2, message: "The URL must be an https origin such as https://example.com (plain http only for localhost)." }));
};

export const resolveUrl = (flag: Option.Option<string>) =>
  Effect.gen(function* () {
    if (Option.isSome(flag)) return yield* parseUrl(flag.value);
    const env = yield* Config.option(Config.String("APP_URL")).pipe(Effect.orDie);
    if (Option.isSome(env)) return yield* parseUrl(env.value);
    const saved = yield* readSaved;
    if (saved.url !== undefined) return yield* parseUrl(saved.url);
    return yield* new CliFailure({ exitCode: 2, message: "Which server? Pass --url, set APP_URL, or run login --url <url> once." });
  });

const resolveKey = (url: URL) =>
  Effect.gen(function* () {
    const env = yield* Config.option(Config.Redacted("APP_AGENT_KEY")).pipe(Effect.orDie);
    if (Option.isSome(env)) return env.value;
    const saved = (yield* readSaved).keys[url.origin];
    if (saved !== undefined) return Redacted.make(saved);
    return yield* new CliFailure({ exitCode: 4, message: `No agent key for ${url.origin}. Run login, or set APP_AGENT_KEY.` });
  });

/** The typed client of the backend contract, sending the key as a bearer token. */
export const clientFor = (url: URL, key: Redacted.Redacted<string>) =>
  HttpApiClient.make(AppApi, { baseUrl: url, transformClient: HttpClient.mapRequest(HttpClientRequest.bearerToken(key)) });

/** Resolves the URL and key and returns the client: what every API command starts with. */
export const connect = (flag: Option.Option<string>) =>
  Effect.gen(function* () {
    const url = yield* resolveUrl(flag);
    const key = yield* resolveKey(url);
    return yield* clientFor(url, key);
  });

export const saveKey = (url: URL, key: Redacted.Redacted<string>) =>
  Effect.gen(function* () {
    const saved = yield* readSaved;
    return yield* writeSaved({ url: url.origin, keys: { ...saved.keys, [url.origin]: Redacted.value(key) } });
  });

/** Forgets the key saved for a URL; reports whether there was one. */
export const forgetKey = (url: URL) =>
  Effect.gen(function* () {
    const saved = yield* readSaved;
    if (saved.keys[url.origin] === undefined) return false;
    const { [url.origin]: _forgotten, ...keys } = saved.keys;
    yield* writeSaved({ ...saved, keys });
    return true;
  });
