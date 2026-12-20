import * as Cause from "effect/Cause";
import * as Console from "effect/Console";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import { CliError, CliOutput } from "effect/cli";
import { HttpClientError } from "effect/http";
import type { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import type { AppApi } from "@app/backend/contract";

/** Exit codes: 2 usage or invalid input, 3 not found, 4 not authenticated, 5 unavailable or rate limited, 1 anything else. */
export class CliFailure extends Data.TaggedError("CliFailure")<{
  readonly exitCode: number;
  readonly message: string;
}> {
  get [Runtime.errorExitCode]() {
    return this.exitCode;
  }
}

/** Every failure the contract declares: each endpoint's own errors and its middlewares'. */
export type ContractError = HttpApiEndpoint.Errors<HttpApiGroup.Endpoints<typeof AppApi extends HttpApi.HttpApi<string, infer Groups> ? Groups : never>>;

/**
 * An exit code and a line for every failure the contract declares, keyed by
 * its tag. The type demands every tag: a new contract error fails the CLI's
 * build until it has an entry here, as it fails the web build until every
 * screen handles it.
 */
export type ContractFailures = { readonly [Tag in ContractError["_tag"]]: (error: Extract<ContractError, { readonly _tag: Tag }>) => CliFailure };

const contractFailures: ContractFailures = {
  NotFound: () => new CliFailure({ exitCode: 3, message: "Not found: nothing with that id belongs to you." }),
  Unauthorized: (error) =>
    new CliFailure({ exitCode: 4, message: `The agent key was rejected (${error.message}). Create a new one on the Agent keys page, then run login.` }),
  ValidationError: (error) => new CliFailure({ exitCode: 2, message: error.message }),
};

const isContractError = (error: unknown): error is ContractError =>
  Predicate.hasProperty(error, "_tag") && typeof error._tag === "string" && Object.hasOwn(contractFailures, error._tag);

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
  if (isContractError(error)) return (contractFailures[error._tag] as (error: ContractError) => CliFailure)(error);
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
