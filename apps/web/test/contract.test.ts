import { describe, expect, mock, test } from "bun:test";
import { dehydrate, hydrate, MutationObserver, QueryClient } from "@tanstack/react-query";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { HttpApiError } from "effect/http-api";
import { Unauthorized } from "@app/backend/contract";
import { NoteView, ValidationError } from "@app/backend/contract/notes";

/**
 * The contract bridge (src/client/contract.ts) makes three promises:
 *
 * 1. Failures the contract declares arrive as data, typed, as real class
 *    instances: NotFound from the endpoint, Unauthorized and ValidationError
 *    from the group's middlewares.
 * 2. Anything else (transport, defects) still throws, so error boundaries and
 *    the QueryClient's retry keep owning the unexpected.
 * 3. Query data survives SSR: the cache holds plain JSON, so TanStack's
 *    dehydrate/hydrate carry it (seroval, the SSR serializer, throws on class
 *    instances), and `select` decodes it back into instances in the browser.
 *
 * A scripted client stands in for HttpApiClient: same shape, chosen outcomes.
 */

let next: Effect.Effect<unknown, unknown> = Effect.void;
const scripted = () => next;
mock.module("../src/http-client.ts", () => ({
  getAppClient: async () => ({ notes: { listNotes: scripted, createNote: scripted, destroyNote: scripted } }),
}));
const { contractMutation, contractQuery } = await import("../src/client/contract.ts");

const note = new NoteView({ id: "n1", title: "Hello", body: "", createdAt: "2026-12-08T00:00:00.000Z", imageUrl: null });
const transportFailure = new HttpClientError.HttpClientError({
  reason: new HttpClientError.TransportError({ request: HttpClientRequest.get("/api/notes"), cause: new Error("socket hang up") }),
});

describe("contractQuery: listNotes through SSR", () => {
  const options = contractQuery("notes", "listNotes");

  /** The route loader on the server, the payload over the wire, useSuspenseQuery in the browser. */
  const serverRender = async () => {
    const server = new QueryClient();
    await server.fetchQuery(options);
    const payload = JSON.parse(JSON.stringify(dehydrate(server)));
    const browser = new QueryClient();
    hydrate(browser, payload);
    const json = browser.getQueryData(options.queryKey);
    if (json === undefined) throw new Error("the query did not survive dehydration");
    return options.select(json);
  };

  test("rows arrive in the browser as NoteView instances", async () => {
    next = Effect.succeed({ notes: [note] });
    const data = await serverRender();
    if (!Result.isSuccess(data)) throw new Error("expected a success");
    expect(data.success.notes[0]).toBeInstanceOf(NoteView);
    expect(data.success.notes[0]?.title).toBe("Hello");
  });

  test("a middleware failure (Unauthorized) is dehydrated as data, not dropped as an error", async () => {
    next = Effect.fail(new Unauthorized({ message: "Session expired" }));
    const data = await serverRender();
    if (!Result.isFailure(data)) throw new Error("expected a failure");
    expect(data.failure).toBeInstanceOf(Unauthorized);
    expect(data.failure._tag).toBe("Unauthorized");
  });

  test("transport failures and defects still throw", async () => {
    next = Effect.fail(transportFailure);
    await expect(new QueryClient().fetchQuery(options)).rejects.toBeDefined();
    next = Effect.die(new Error("bug"));
    await expect(new QueryClient().fetchQuery(options)).rejects.toBeDefined();
  });

  test("the /demo loader warms the cache and gives the router nothing to serialize", async () => {
    // SSR serializes loader data with seroval, and query() applies `select`:
    // returning it would put NoteView instances there, drop the router state
    // from the HTML, and blank the page on hydration.
    next = Effect.succeed({ notes: [note] });
    const { Route } = await import("../src/routes/_authed/demo.tsx");
    const queryClient = new QueryClient();
    const loaderData = await Route.options.loader?.({ context: { queryClient } } as never);
    expect(loaderData).toBeUndefined();
    expect(queryClient.getQueryData(options.queryKey)).toEqual({ _tag: "Success", success: { notes: [{ ...note }] } });
  });
});

describe("contractMutation: destroyNote", () => {
  const destroy = async () => {
    const observer = new MutationObserver(new QueryClient(), contractMutation("notes", "destroyNote"));
    await observer.mutate({ params: { id: "n1" } }).catch(() => undefined);
    return observer.getCurrentResult();
  };

  test("an endpoint failure (NotFound) settles the mutation with a Failure, so onSuccess runs", async () => {
    next = Effect.fail(new HttpApiError.NotFound());
    const result = await destroy();
    expect(result.isSuccess).toBe(true);
    if (result.data === undefined || !Result.isFailure(result.data)) throw new Error("expected a failure");
    expect(result.data.failure._tag).toBe("NotFound");
  });

  test("a middleware failure (ValidationError) keeps the server's message", async () => {
    next = Effect.fail(new ValidationError({ message: "Title is required" }));
    const result = await destroy();
    if (result.data === undefined || !Result.isFailure(result.data)) throw new Error("expected a failure");
    expect(result.data.failure).toBeInstanceOf(ValidationError);
  });

  test("isError means the unexpected only: a transport failure", async () => {
    next = Effect.fail(transportFailure);
    const result = await destroy();
    expect(result.isError).toBe(true);
    expect(result.data).toBeUndefined();
  });
});
