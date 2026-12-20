import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import { failOpen } from "../config/rate-limit.ts";

/**
 * The edge limiter is best-effort and fails open; the one thing it must
 * never do is fail quietly. (The counting itself is Cloudflare's, per
 * location and approximate, so no test here can stand for what the edge
 * does.)
 */
describe("the rate limiter", () => {
  test("a limiter that fails lets the request through, and says so in the logs", async () => {
    const lines: Array<string> = [];
    const capture = Logger.make(({ logLevel, message }) => {
      lines.push(`${logLevel}: ${Array.isArray(message) ? message.join(" ") : String(message)}`);
    });
    const outcome = await Effect.runPromise(Effect.fail(new Error("binding missing")).pipe(failOpen("auth"), Effect.provide(Logger.layer([capture]))));
    expect(outcome.success).toBe(true);
    expect(lines).toEqual(["Warn: The auth rate limit is unavailable, so the request is allowed."]);
  });

  test("a limiter that answers is left alone, and logs nothing", async () => {
    const lines: Array<string> = [];
    const capture = Logger.make(({ message }) => {
      lines.push(String(message));
    });
    const outcome = await Effect.runPromise(Effect.succeed({ success: false }).pipe(failOpen("auth"), Effect.provide(Logger.layer([capture]))));
    expect(outcome.success).toBe(false);
    expect(lines).toEqual([]);
  });
});
