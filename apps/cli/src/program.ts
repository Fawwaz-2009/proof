import * as Effect from "effect/Effect";
import { Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";
import packageJson from "../package.json" with { type: "json" };
import { authCommands } from "./commands/auth.ts";
import { notes } from "./commands/notes.ts";
import { root } from "./commands/root.ts";
import { reportFailure } from "./errors.ts";

/** The command tree: one entry per resource, next to the account commands. */
const command = root.pipe(Command.withSubcommands([...authCommands, notes]));

export const runCli = (args?: ReadonlyArray<string>) =>
  (args === undefined ? Command.run(command, { version: packageJson.version }) : Command.runWith(command, { version: packageJson.version })(args)).pipe(
    Effect.timeout("30 seconds"),
    Effect.provide(FetchHttpClient.layer),
    Effect.catch(reportFailure),
    Effect.catchDefect(reportFailure),
  );
