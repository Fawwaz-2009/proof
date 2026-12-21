import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Validator } from "@seriousme/openapi-schema-validator";
import { AppApi, SessionCookieName } from "../src/contracts/index.ts";
import { makeTestBackend, type TestBackend } from "./support/backend.ts";

/**
 * The API docs are generated from the contract: /api/openapi.json is the
 * OpenAPI document, /api/docs the Scalar page that renders it. Both are
 * public; every operation they describe still needs a key or a session.
 */

let backend: TestBackend;
let document: Record<string, any>;

beforeAll(async () => {
  backend = await makeTestBackend();
  const response = await backend.fetch("/api/openapi.json");
  expect(response.status).toBe(200);
  document = (await response.json()) as Record<string, any>;
});
afterAll(() => backend.dispose());

describe("/api/openapi.json", () => {
  test("is a valid OpenAPI document", async () => {
    const validator = new Validator();
    const result = await validator.validate(document);
    expect(result.errors).toBeUndefined();
    expect(result.valid).toBe(true);
    expect(validator.version).toStartWith("3.1");
  });

  test("covers every endpoint, under the /api prefix the website forwards", () => {
    // Read from the contract, so a new resource is covered without editing this test.
    const endpoints = Object.values(AppApi.groups).flatMap((group) => Object.values(group.endpoints));
    const paths = new Set(endpoints.map((endpoint) => endpoint.path.replace(/:(\w+)/g, "{$1}")));
    expect(Object.keys(document.paths).sort()).toEqual([...paths].sort());
    for (const path of paths) expect(path).toStartWith("/api/");
    for (const endpoint of endpoints) {
      expect(document.paths[endpoint.path.replace(/:(\w+)/g, "{$1}")]).toHaveProperty(endpoint.method.toLowerCase());
    }
    expect(Object.keys(document.paths)).toEqual(expect.arrayContaining(["/api/agent-keys", "/api/me", "/api/notes", "/api/notes/{id}"]));
  });

  test("documents notes for every door: summaries, descriptions, errors, the bearer scheme", () => {
    const show = document.paths["/api/notes/{id}"].get;
    expect(show.summary).toBe("Show a note");
    expect(show.description).toContain("NotFound");
    expect(Object.keys(show.responses)).toEqual(expect.arrayContaining(["200", "401", "404"]));
    expect(show.security).toEqual(expect.arrayContaining([{ agentKey: [] }]));
    expect(document.components.securitySchemes.agentKey).toMatchObject({ type: "http", scheme: "Bearer" });
  });

  test("keeps key management off the agent-key scheme", () => {
    for (const operation of Object.values(document.paths["/api/agent-keys"]) as Array<{ security?: unknown }>) {
      expect(JSON.stringify(operation.security ?? [])).not.toContain("agentKey");
    }
  });

  test("documents the session cookie as the only way into session-only endpoints", () => {
    const sessionOnly = [...Object.values(document.paths["/api/agent-keys"]), ...Object.values(document.paths["/api/agent-keys/{id}"])] as Array<{
      security?: unknown;
      responses: Record<string, unknown>;
    }>;
    expect(sessionOnly).toHaveLength(3);
    for (const operation of sessionOnly) {
      expect(operation.security).toEqual([{ session: [] }]);
      expect(Object.keys(operation.responses)).toContain("401");
    }
    expect(document.components.securitySchemes.session).toMatchObject({ type: "apiKey", in: "cookie", name: SessionCookieName });
  });
});

describe("/api/docs", () => {
  test("serves the Scalar reference page with the document inlined", async () => {
    const response = await backend.fetch("/api/docs");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    const html = await response.text();
    expect(html).toContain("https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.86.2/");
    expect(html).toContain("/api/notes/{id}");
  });

  test("loads Scalar only with an integrity hash, so the browser refuses any other bytes", async () => {
    const html = await (await backend.fetch("/api/docs")).text();
    const external = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/g)];
    expect(external.map(([, src]) => src)).toEqual(["https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.86.2/dist/browser/standalone.js"]);
    const [tag] = external[0]!;
    expect(tag).toContain('integrity="sha384-YuOZ5jIbldSgSuttNfyeouw1g/AT8JOEM2ghjtTg9JAozxF7Ut4FOSqfQXp3LU33"');
    expect(tag).toContain('crossorigin="anonymous"');
  });

  test("keeps the inlined document from closing its script element", async () => {
    const html = await (await backend.fetch("/api/docs")).text();
    const inline = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";
    expect(inline).toContain("window.Scalar.createApiReference");
    expect(inline).not.toContain("<");
  });
});
