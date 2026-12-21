import { expect } from "bun:test";
import { join } from "node:path";
import { BunServices } from "@effect/platform-bun";
import * as Cause from "effect/Cause";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Runtime from "effect/Runtime";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import { FetchHttpClient } from "effect/http";
import { TestConsole } from "effect/testing";
import type { TestBackend } from "@app/backend/testing";
import { runCli } from "../../src/program.ts";

/** What one CLI run did: its exit code, its output lines, and every request it sent. */
export interface Run {
  readonly code: number;
  readonly stdout: ReadonlyArray<string>;
  readonly stderr: ReadonlyArray<string>;
  readonly requests: ReadonlyArray<Request>;
}

export interface RunOptions {
  readonly env?: Record<string, string>;
  readonly stdin?: string;
}

/**
 * The real command tree (parsed by effect/cli, through the typed contract
 * client) against the backend in-process: the same composition the Worker
 * serves. `dir` is the run's HOME, and its config file lives inside it, so
 * nothing reads the developer's own. `env` applies to every run, and each
 * run's own env goes on top.
 */
export const makeCli = (backend: TestBackend, dir: string, env: Record<string, string> = {}) => {
  const configFile = join(dir, "config", "config.json");

  const cli = async (args: ReadonlyArray<string>, options: RunOptions = {}): Promise<Run> => {
    const requests: Array<Request> = [];
    const fetch = Object.assign(
      async (...[input, init]: Parameters<typeof globalThis.fetch>) => {
        const request = typeof input === "string" || input instanceof URL ? new Request(input.toString(), init) : new Request(input, init);
        requests.push(request.clone());
        return backend.fetch(request);
      },
      { preconnect: globalThis.fetch.preconnect },
    );
    const runEnv = { APP_CLI_CONFIG: configFile, HOME: dir, ...env, ...options.env };
    return Effect.runPromise(
      Effect.gen(function* () {
        const exit = yield* Effect.exit(runCli(args));
        return {
          code: Exit.isSuccess(exit) ? 0 : Runtime.getErrorExitCode(Cause.squash(exit.cause)),
          stdout: (yield* TestConsole.logLines).map(String),
          stderr: (yield* TestConsole.errorLines).map(String),
          requests,
        };
      }).pipe(
        Effect.provide(Stdio.layerTest({ stdin: options.stdin === undefined ? Stream.empty : Stream.make(new TextEncoder().encode(options.stdin)) })),
        Effect.provide([BunServices.layer, TestConsole.layer]),
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(runEnv))),
        Effect.provideService(FetchHttpClient.Fetch, fetch),
      ),
    );
  };

  return { cli, configFile };
};

/** The one JSON document a `--json` run prints. */
export const json = (run: Run) => {
  expect(run.stdout).toHaveLength(1);
  return JSON.parse(run.stdout[0]!);
};

/** The key never reaches stdout or stderr, whatever the command. */
export const expectNoKey = (run: Run, key: string) => expect([...run.stdout, ...run.stderr].join("\n")).not.toContain(key);
