import { mutationOptions, queryOptions } from "@tanstack/react-query";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import { HttpApiEndpoint, type HttpApiGroup, type HttpApiMiddleware } from "effect/http-api";
import { AppApi } from "@app/backend/contract";
import { getAppClient, type AppClient } from "../http-client";

/**
 * The contract bridge: the one place where a typed-client call becomes
 * TanStack Query options, without dropping its error channel.
 *
 * - Failures the contract declares (the endpoint's own, plus its
 *   middlewares') become data: `Result<Success, NotFound | Unauthorized | ...>`.
 *   They are answers, so they never trip an error boundary or a retry.
 * - Everything else (transport, decoding, defects) still throws, so route
 *   errorComponents and the QueryClient's `retry` keep owning the unexpected.
 * - Query data crosses SSR dehydration as JSON, through a codec derived from
 *   the endpoint definition itself, so rows and tagged errors arrive on the
 *   client as real class instances: no more stripping prototypes for seroval.
 */

type Group = keyof AppClient & string;
type EndpointOf<G extends Group> = keyof AppClient[G] & string;

/** Client methods are generic over `responseMode`; the bridge always uses the default, decoded-only. */
type Decoded<A> = Exclude<A, HttpClientResponse.HttpClientResponse | readonly [unknown, HttpClientResponse.HttpClientResponse]>;

/** One endpoint's request args, success and error, read off the typed client. */
type Call<G extends Group, K extends EndpointOf<G>> = AppClient[G][K] extends (...args: infer Args) => Effect.Effect<infer A, infer E, never>
  ? { readonly args: Args; readonly success: Decoded<A>; readonly error: E }
  : never;

/** What the contract can fail with. Transport and decode failures are not part of it. */
export type ContractError<E> = Exclude<E, HttpClientError.HttpClientError | Schema.SchemaError>;

/** Every failure one endpoint declares, e.g. `NotFound | Unauthorized | ValidationError` for destroyNote. */
export type ContractFailure<G extends Group, K extends EndpointOf<G>> = ContractError<Call<G, K>["error"]>;

/** What a contract query or mutation resolves to. */
export type ContractResult<G extends Group, K extends EndpointOf<G>> = Result.Result<Call<G, K>["success"], ContractFailure<G, K>>;

interface Wire {
  readonly isContractError: (u: unknown) => boolean;
  readonly encode: (result: Result.Result<unknown, unknown>) => Schema.Json;
  readonly decode: (json: Schema.Json) => Result.Result<unknown, unknown>;
}

const wires = new Map<string, Wire>();

/** Guard and JSON codec for one endpoint, built once from the contract's own schemas. */
const wireFor = (group: string, endpoint: string): Wire => {
  const id = `${group}.${endpoint}`;
  const cached = wires.get(id);
  if (cached) return cached;

  const definition = (AppApi.groups as unknown as Record<string, HttpApiGroup.Constraint>)[group]?.endpoints[endpoint];
  if (!HttpApiEndpoint.isHttpApiEndpoint(definition)) throw new Error(`AppApi has no endpoint ${id}`);

  // Same sources the server uses: errors declared on the endpoint, plus each middleware's (Unauthorized, ValidationError).
  const middlewareErrors = Array.from(definition.middlewares, (key) => Array.from((key as HttpApiMiddleware.AnyService).error));
  const failure = Schema.Union([...definition.error, ...middlewareErrors.flat()]);
  const success = definition.success.size > 0 ? Schema.Union([...definition.success]) : Schema.Void;
  // The union members are only known at runtime, so the codec's static type is pinned here, once.
  const codec = Schema.toCodecJson(Schema.Result(success, failure)) as unknown as Schema.Codec<Result.Result<unknown, unknown>, Schema.Json>;

  const wire: Wire = {
    isContractError: Schema.is(failure),
    encode: Schema.encodeSync(codec),
    decode: Schema.decodeSync(codec),
  };
  wires.set(id, wire);
  return wire;
};

/** Declared failures move into the success channel; anything else is re-raised, and will throw. */
const settle = <A, E>(
  effect: Effect.Effect<A, E>,
  isContractError: (u: unknown) => boolean,
): Effect.Effect<Result.Result<A, ContractError<E>>, Exclude<E, ContractError<E>>> =>
  Effect.result(effect).pipe(
    Effect.flatMap((result) =>
      Result.isFailure(result) && !isContractError(result.failure)
        ? Effect.fail(result.failure as Exclude<E, ContractError<E>>)
        : Effect.succeed(result as Result.Result<A, ContractError<E>>),
    ),
  );

const run = async <G extends Group, K extends EndpointOf<G>>(group: G, endpoint: K, args: Call<G, K>["args"], wire: Wire): Promise<ContractResult<G, K>> => {
  const client = await getAppClient();
  const method = client[group][endpoint] as (...args: Call<G, K>["args"]) => Effect.Effect<Call<G, K>["success"], Call<G, K>["error"]>;
  return Effect.runPromise(settle(method(...args), wire.isContractError));
};

/** Key prefix for a whole group or one endpoint, for invalidation. */
export const contractKey = <G extends Group>(group: G, endpoint?: EndpointOf<G>) =>
  endpoint === undefined ? (["contract", group] as const) : (["contract", group, endpoint] as const);

/**
 * Query options for one endpoint. `data` is a `Result`: match it.
 * The cache (and the SSR payload) holds JSON; `select` decodes it with a
 * per-endpoint stable function, so it doesn't re-run on every render.
 */
export const contractQuery = <G extends Group, K extends EndpointOf<G>>(group: G, endpoint: K, ...args: Call<G, K>["args"]) => {
  const wire = wireFor(group, endpoint);
  return queryOptions({
    queryKey: ["contract", group, endpoint, args] as const,
    queryFn: async () => wire.encode(await run(group, endpoint, args, wire)),
    select: wire.decode as (json: Schema.Json) => ContractResult<G, K>,
  });
};

/**
 * Mutation options for one endpoint. Variables are the endpoint's request;
 * `data` is a `Result`. `isError` now means the unexpected only.
 */
export const contractMutation = <G extends Group, K extends EndpointOf<G>>(group: G, endpoint: K) => {
  const wire = wireFor(group, endpoint);
  return mutationOptions({
    mutationKey: contractKey(group, endpoint),
    mutationFn: (request: Call<G, K>["args"][0]) => run(group, endpoint, [request] as unknown as Call<G, K>["args"], wire),
  });
};
