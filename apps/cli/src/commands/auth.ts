import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import { Command, Prompt } from "effect/cli";
import { AgentKeyLength, AgentKeyPrefix, Caller, isWellFormedAgentKey } from "@app/backend/contract";
import { clientFor, connect, forgetKey, resolveUrl, saveKey } from "../connection.ts";
import { CliFailure } from "../errors.ts";
import { printResult } from "../output.ts";
import { root } from "./root.ts";

/** The key from stdin when piped (`login < key.txt`), else a prompt that does not echo. */
const readKey = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio;
  const raw = (yield* stdio.stdinIsTerminal)
    ? Redacted.value(yield* Prompt.run(Prompt.Hidden({ message: "Paste your agent key (input is hidden)" })))
    : yield* stdio.stdin.pipe(Stream.decodeText(), Stream.mkString, Effect.orDie);
  const key = raw.trim();
  if (!isWellFormedAgentKey(key)) {
    return yield* new CliFailure({
      exitCode: 2,
      message: `That is not an agent key: a key starts with ${AgentKeyPrefix}, is ${AgentKeyLength} characters long and ends in a checksum. Copy it again from the Agent keys page.`,
    });
  }
  return Redacted.make(key);
});

const login = Command.make(
  "login",
  {},
  Effect.fn(function* () {
    const { url: urlFlag, json } = yield* root;
    const url = yield* resolveUrl(urlFlag);
    const key = yield* readKey;
    // Prove the key works before keeping it.
    const caller = yield* (yield* clientFor(url, key)).me.whoami();
    const file = yield* saveKey(url, key);
    yield* printResult(json, Caller, caller, (caller) => `Logged in to ${url.origin} as ${caller.email}. The key is saved in ${file}.`);
  }),
).pipe(Command.withDescription("Save an agent key for a site: piped on stdin, or pasted at a hidden prompt."));

const LoggedOut = Schema.Struct({ url: Schema.String, forgotten: Schema.Boolean });

const logout = Command.make(
  "logout",
  {},
  Effect.fn(function* () {
    const { url: urlFlag, json } = yield* root;
    const url = yield* resolveUrl(urlFlag);
    const forgotten = yield* forgetKey(url);
    yield* printResult(json, LoggedOut, { url: url.origin, forgotten }, ({ url, forgotten }) =>
      forgotten ? `Forgot the key for ${url}. Revoke it on the Agent keys page if it should stop working.` : `No key was saved for ${url}.`,
    );
  }),
).pipe(Command.withDescription("Forget the saved key for a site (revoking it is done on the Agent keys page)."));

const whoami = Command.make(
  "whoami",
  {},
  Effect.fn(function* () {
    const { url, json } = yield* root;
    const client = yield* connect(url);
    const caller = yield* client.me.whoami();
    yield* printResult(json, Caller, caller, (caller) => `${caller.name === caller.email ? caller.email : `${caller.name} <${caller.email}>`}${via(caller)}`);
  }),
).pipe(Command.withDescription("Show whose key this is, and which key."));

/** Which credential the server saw: always a key from the CLI, named the way the Agent keys page names it. */
const via = ({ credential }: Caller) => (credential._tag === "AgentKey" ? `, with the key "${credential.name}" (${credential.prefix}…)` : ", with a browser session");

export const authCommands = [login, logout, whoami] as const;
