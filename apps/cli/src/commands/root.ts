import { Command, Flag } from "effect/cli";

/** The root command and the flags every command shares (accepted before or after the subcommand). */
export const root = Command.make("app").pipe(
  Command.withDescription("Work with your account from the terminal, authenticated with an agent key."),
  Command.withSharedFlags({
    url: Flag.String("url").pipe(Flag.withDescription("The site's address, e.g. https://example.com. Defaults to APP_URL, then the last login."), Flag.optional),
    json: Flag.Boolean("json").pipe(Flag.withDescription("Print the API's JSON instead of text."), Flag.withDefault(false)),
  }),
);
