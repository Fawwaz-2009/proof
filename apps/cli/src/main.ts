import { BunRuntime, BunServices } from "@effect/platform-bun";
import * as Effect from "effect/Effect";
import { runCli } from "./program.ts";

BunRuntime.runMain(runCli().pipe(Effect.provide(BunServices.layer)), { disableErrorReporting: true });
