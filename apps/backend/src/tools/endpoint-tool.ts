import * as Alchemy from "alchemy";
import { Tool } from "effect/ai";
import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import { HttpApiEndpoint, OpenApi } from "effect/http-api";
import { CurrentUser } from "../contracts/auth.ts";

type Or<A, Fallback> = [A] extends [never] ? Fallback : A;

/** What a tool needs from an endpoint: its name, schemas and OpenAPI annotations. */
type ToolableEndpoint = HttpApiEndpoint.ConstraintRequest & Pick<HttpApiEndpoint.Top, "method" | "params" | "success" | "error" | "annotations">;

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
 * returns the endpoint's own success and failure schemas. Parameters
 * default to the endpoint's path params; pass `parameters` when the HTTP
 * input does not fit a tool call (createNote's multipart upload, for
 * example). Every tool runs as the agent key's owner (`CurrentUser`), in
 * the request's RuntimeContext, exactly like the controller it mirrors.
 *
 * The hints follow the HTTP method's own semantics (RFC 9110): GET is
 * safe, so read-only; DELETE is destructive; GET, PUT and DELETE are
 * idempotent. An endpoint tool touches this app's data only, so none is
 * open-world. Override any hint with `.annotate` on the returned tool.
 */
export const endpointTool = <
  const Endpoint extends ToolableEndpoint,
  Parameters extends Schema.Constraint = Or<HttpApiEndpoint.Params<Endpoint>, typeof Tool.EmptyParams>,
>(
  endpoint: Endpoint,
  options?: { readonly parameters?: Parameters },
) => {
  const tool = Tool.make(endpoint.identifier as HttpApiEndpoint.Identifier<Endpoint>, {
    description: Context.getOrUndefined(endpoint.annotations, OpenApi.Description),
    parameters: (options?.parameters ?? endpoint.params ?? Tool.EmptyParams) as Parameters,
    success: oneOf(endpoint.success) as unknown as HttpApiEndpoint.Success<Endpoint>,
    failure: (oneOf(endpoint.error) ?? Schema.Never) as Or<HttpApiEndpoint.Error<Endpoint>, typeof Schema.Never>,
    dependencies: [CurrentUser, Alchemy.RuntimeContext],
  });
  const hinted = tool
    .annotate(Tool.Readonly, endpoint.method === "GET")
    .annotate(Tool.Destructive, endpoint.method === "DELETE")
    .annotate(Tool.Idempotent, endpoint.method === "GET" || endpoint.method === "PUT" || endpoint.method === "DELETE")
    .annotate(Tool.OpenWorld, false);
  const title = Context.getOrUndefined(endpoint.annotations, OpenApi.Summary);
  return title === undefined ? hinted : hinted.annotate(Tool.Title, title);
};
