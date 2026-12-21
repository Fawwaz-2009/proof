import { describe, expect, test } from "bun:test";
import { Tool } from "effect/ai";
import * as Schema from "effect/Schema";
import { HttpApiEndpoint } from "effect/http-api";
import { CreateNote, ListNotes, NoteFields } from "../src/contracts/index.ts";
import { endpointTool } from "../src/tools/endpoint-tool.ts";

/**
 * endpointTool makes an endpoint's whole input the tool's parameters, and
 * refuses, loudly, an input a JSON tool call cannot carry: a compile error
 * where the types can see the shape (the @ts-expect-error lines below are
 * checked by tsc), a startup error everywhere.
 */

const RenameThing = HttpApiEndpoint.patch("renameThing", "/things/:id", {
  params: { id: Schema.String },
  query: { notify: Schema.optional(Schema.Boolean) },
  payload: Schema.Struct({ title: Schema.String }),
  success: Schema.Struct({ id: Schema.String, title: Schema.String }),
});

const jsonSchema = (tool: Tool.Any) => Tool.getJsonSchema(tool) as { properties?: Record<string, unknown>; required?: ReadonlyArray<string> };

describe("endpointTool parameters", () => {
  test("are the path params, the query and a JSON payload, merged", () => {
    const tool = endpointTool(RenameThing);
    const schema = jsonSchema(tool);
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual(["id", "notify", "title"]);
    expect([...(schema.required ?? [])].sort()).toEqual(["id", "title"]);

    // The handler sees every field, typed: this assignment is checked by tsc.
    const parameters: Tool.Parameters<typeof tool> = { id: "thing-1", title: "Renamed", notify: true };
    expect(Schema.decodeUnknownSync(tool.parametersSchema)(parameters)).toEqual(parameters);
  });

  test("are empty for an endpoint without input", () => {
    expect(endpointTool(ListNotes).parametersSchema).toBe(Tool.EmptyParams);
  });

  test("a multipart upload needs explicit parameters: it does not compile without them, and throws at startup", () => {
    // @ts-expect-error createNote is multipart: the tool must say which fields it takes.
    expect(() => endpointTool(CreateNote)).toThrow(
      "endpointTool(createNote): its payload is multipart/form-data, which a tool call cannot carry. Pass { parameters } with the fields the tool takes",
    );
    expect(Object.keys(jsonSchema(endpointTool(CreateNote, { parameters: Schema.Struct(NoteFields) })).properties ?? {}).sort()).toEqual(["body", "title"]);
  });

  test("request headers need explicit parameters too", () => {
    const WithHeaders = HttpApiEndpoint.post("withHeaders", "/with-headers", { headers: { "x-request-tag": Schema.String } });
    // @ts-expect-error a tool call carries no headers.
    expect(() => endpointTool(WithHeaders)).toThrow("it declares request headers");
  });

  test("a field in two places is refused at startup", () => {
    const Clash = HttpApiEndpoint.patch("clash", "/clash/:id", { params: { id: Schema.String }, payload: Schema.Struct({ id: Schema.String }) });
    expect(() => endpointTool(Clash)).toThrow('"id" is in more than one of its path params, query and payload');
  });
});
