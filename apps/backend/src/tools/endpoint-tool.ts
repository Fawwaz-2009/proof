import * as Alchemy from "alchemy";
import { Tool } from "effect/ai";
import type { Brand } from "effect/Brand";
import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import type { Simplify } from "effect/Types";
import { HttpApiEndpoint, type HttpApiSchema, OpenApi } from "effect/http-api";
import { CurrentCredential, CurrentUser } from "../contracts/auth.ts";

type Or<A, Fallback> = [A] extends [never] ? Fallback : A;

/** What a tool needs from an endpoint: its name, its inputs, its schemas and its OpenAPI annotations. */
type ToolableEndpoint = HttpApiEndpoint.ConstraintRequest &
  Pick<HttpApiEndpoint.Top, "identifier" | "method" | "params" | "query" | "headers" | "payload" | "success" | "error" | "annotations">;

/**
 * The fields of one input part: none when the endpoint has no such part,
 * never when the part is not a plain struct. The endpoint wraps each part
 * in a wire codec (string tree for the URL, JSON for a body); `schema` is
 * the struct it was declared with.
 */
type PartFields<S> = [S] extends [never]
  ? {}
  : S extends { readonly schema: Schema.Struct<infer Fields> }
    ? Fields
    : S extends Schema.Struct<infer Fields>
      ? Fields
      : never;

type IsMultipart<S> = [S] extends [never]
  ? false
  : S extends { readonly Type: Brand<HttpApiSchema.MultipartTypeId> | Brand<HttpApiSchema.MultipartStreamTypeId> }
    ? true
    : false;

/** Path params, query and payload fields as one record, or never when the input cannot be a JSON tool call. */
type DerivedFields<Endpoint extends ToolableEndpoint> =
  IsMultipart<HttpApiEndpoint.Payload<Endpoint>> extends true
    ? never
    : [HttpApiEndpoint.Headers<Endpoint>] extends [never]
      ? PartFields<HttpApiEndpoint.Params<Endpoint>> & PartFields<HttpApiEndpoint.Query<Endpoint>> & PartFields<HttpApiEndpoint.Payload<Endpoint>>
      : never;

/** The tool parameters an endpoint's input derives to; never when it needs an explicit `parameters`. */
export type DerivedParameters<Endpoint extends ToolableEndpoint> = [DerivedFields<Endpoint>] extends [never]
  ? never
  : [keyof DerivedFields<Endpoint>] extends [never]
    ? typeof Tool.EmptyParams
    : Schema.Struct<Extract<Simplify<DerivedFields<Endpoint>>, Schema.Struct.Fields>>;

/** The endpoint's input as one record of fields, or why it cannot be one. */
const deriveFields = (endpoint: ToolableEndpoint): Schema.Struct.Fields | string => {
  if (endpoint.headers !== undefined) return "it declares request headers, which a tool call cannot carry";
  const parts: Array<readonly [string, Schema.Top]> = [];
  if (endpoint.params !== undefined) parts.push(["path params", endpoint.params]);
  if (endpoint.query !== undefined) parts.push(["query", endpoint.query]);
  for (const { encoding, schemas } of endpoint.payload.values()) {
    if (encoding._tag !== "Json" && encoding._tag !== "FormUrlEncoded") return `its payload is ${encoding.contentType}, which a tool call cannot carry`;
    if (endpoint.payload.size > 1 || schemas.length > 1) return "it accepts more than one payload shape";
    parts.push(["payload", schemas[0]]);
  }
  const fields: Record<string, Schema.Struct.Fields[string]> = {};
  for (const [part, wire] of parts) {
    const declared: unknown = "schema" in wire ? wire.schema : wire;
    if (!Schema.isSchema(declared) || !("fields" in declared)) return `its ${part} is not a plain struct`;
    for (const [name, field] of Object.entries(declared.fields as Schema.Struct.Fields)) {
      if (name in fields) return `"${name}" is in more than one of its path params, query and payload`;
      fields[name] = field;
    }
  }
  return fields;
};

const derivedParameters = (endpoint: ToolableEndpoint): Schema.Top => {
  const fields = deriveFields(endpoint);
  if (typeof fields === "string") {
    throw new Error(`endpointTool(${endpoint.identifier}): ${fields}. Pass { parameters } with the fields the tool takes; its handler supplies the rest.`);
  }
  return Object.keys(fields).length === 0 ? Tool.EmptyParams : Schema.Struct(fields);
};

/**
 * One schema stands for itself; several become their union. An endpoint
 * keeps its schemas in sets typed `Schema.Top`, while the precise types
 * live on its phantom fields (`~Success`, `~Error`, `~Params`): the casts
 * below read the runtime value back as its declared type.
 */
const oneOf = (schemas: ReadonlySet<Schema.Top>): Schema.Top | undefined => {
  const members = [...schemas];
  if (members.length === 0) return undefined;
  if (members.length === 1) return members[0];
  return Schema.Union(members);
};

/**
 * An MCP tool cut from a contract endpoint, so the HTTP API, its docs and
 * the tool cannot drift: the tool takes the endpoint's name, its OpenAPI
 * summary as the title and its description as the tool description, and
 * returns the endpoint's own success and failure schemas. Every tool runs
 * as the agent key's owner (`CurrentUser`, with the key as
 * `CurrentCredential`), in the request's RuntimeContext, exactly like the
 * controller it mirrors.
 *
 * The parameters are the endpoint's whole input: path params, query and a
 * JSON payload, merged into one struct. An input a JSON tool call cannot
 * carry (a multipart upload, a non-struct body, request headers, a field
 * in two places) is never dropped in silence: the call does not compile
 * without `parameters` for the shapes the types can see, and throws at
 * startup for the rest. createNote, a multipart upload, passes its text
 * fields as `parameters`.
 *
 * The hints follow the HTTP method's own semantics (RFC 9110): GET is
 * safe, so read-only; DELETE is destructive; GET, PUT and DELETE are
 * idempotent. An endpoint tool touches this app's data only, so none is
 * open-world. Override any hint with `.annotate` on the returned tool.
 */
export const endpointTool = <const Endpoint extends ToolableEndpoint, Parameters extends Schema.Constraint = DerivedParameters<Endpoint>>(
  endpoint: Endpoint,
  ...[options]: [DerivedParameters<Endpoint>] extends [never]
    ? [inputIsNotJsonSoPassParameters: { readonly parameters: Parameters }]
    : [options?: { readonly parameters?: Parameters }]
) => {
  const tool = Tool.make(endpoint.identifier as HttpApiEndpoint.Identifier<Endpoint>, {
    description: Context.getOrUndefined(endpoint.annotations, OpenApi.Description),
    parameters: (options?.parameters ?? derivedParameters(endpoint)) as Parameters,
    success: oneOf(endpoint.success) as unknown as HttpApiEndpoint.Success<Endpoint>,
    failure: (oneOf(endpoint.error) ?? Schema.Never) as Or<HttpApiEndpoint.Error<Endpoint>, typeof Schema.Never>,
    dependencies: [CurrentUser, CurrentCredential, Alchemy.RuntimeContext],
  });
  const hinted = tool
    .annotate(Tool.Readonly, endpoint.method === "GET")
    .annotate(Tool.Destructive, endpoint.method === "DELETE")
    .annotate(Tool.Idempotent, endpoint.method === "GET" || endpoint.method === "PUT" || endpoint.method === "DELETE")
    .annotate(Tool.OpenWorld, false);
  const title = Context.getOrUndefined(endpoint.annotations, OpenApi.Summary);
  return title === undefined ? hinted : hinted.annotate(Tool.Title, title);
};
