import * as Cause from "effect/Cause";
import * as Console from "effect/Console";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import { CliError, CliOutput } from "effect/cli";
import { HttpClientError } from "effect/http";
import { HttpApiError } from "effect/http-api";
import { Unauthorized, ValidationError } from "@app/backend/contract";

/** Exit codes: 2 usage or invalid input, 3 not found, 4 not authenticated, 5 unavailable or rate limited, 1 anything else. */
export class CliFailure extends Data.TaggedError("CliFailure")<{
  readonly exitCode: number;
  readonly message: string;
}> {
  get [Runtime.errorExitCode]() {
    return this.exitCode;
  }
}

/**
 * Every failure, typed or not, becomes one readable line and an exit code.
 * Messages never echo request headers, so a key cannot leak through an
 * error.
 */
const describe = (error: unknown): CliFailure => {
  if (error instanceof CliFailure) return error;
  if (CliError.isCliError(error)) {
    // The parser already printed help and the parse errors.
    return new CliFailure({ exitCode: 2, message: error._tag === "ShowHelp" ? "" : CliOutput.defaultFormatter().formatCliError(error) });
  }
  if (error instanceof HttpApiError.NotFound) return new CliFailure({ exitCode: 3, message: "Not found: nothing with that id belongs to you." });
  if (error instanceof Unauthorized) {
    return new CliFailure({ exitCode: 4, message: `The agent key was rejected (${error.message}). Create a new one on the Agent keys page, then run login.` });
  }
  if (error instanceof ValidationError) return new CliFailure({ exitCode: 2, message: error.message });
  if (HttpClientError.isHttpClientError(error)) {
    if (error.reason._tag === "StatusCodeError") {
      const status = error.reason.response.status;
      if (status === 429)
        return new CliFailure({ exitCode: 5, message: "The server is rate limiting this address (failed key attempts count most). Wait a minute and try again." });
      return new CliFailure({ exitCode: status >= 500 ? 5 : 1, message: `The server answered HTTP ${status}.` });
    }
    if (error.reason._tag === "TransportError") return new CliFailure({ exitCode: 5, message: "Could not reach the server. Check the URL and your connection." });
  }
  if (Cause.isTimeoutError(error)) return new CliFailure({ exitCode: 5, message: "The server did not answer in time." });
  if (Schema.isSchemaError(error)) return new CliFailure({ exitCode: 1, message: "The server's answer did not match the contract. Is the URL right?" });
  return new CliFailure({ exitCode: 1, message: "The command failed unexpectedly." });
};

export const reportFailure = (error: unknown) => {
  const failure = describe(error);
  return (failure.message ? Console.error(failure.message) : Effect.void).pipe(Effect.andThen(Effect.fail(failure)));
};
