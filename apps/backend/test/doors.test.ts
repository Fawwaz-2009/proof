import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as Context from "effect/Context";
import { type HttpApiEndpoint, OpenApi } from "effect/http-api";
import { AgentAuthenticated, AppApi, Authenticated } from "../src/contracts/index.ts";
import { crossSiteWriteMessage, unknownAgentKeyMessage } from "../src/middlewares/authentication.ts";
import { AppToolkit } from "../src/tools/index.ts";
import { createAgentKey, makeTestBackend, type TestBackend, type TestUser } from "./support/backend.ts";
import { rpcResult, statelessRequest } from "./support/mcp.ts";

/**
 * What every door owes, checked for every endpoint and every tool, read
 * from the contract and the toolkit: a new resource is covered here
 * without a line of its own. Its own test file (copy notes.test.ts) keeps
 * what only it knows: its rows, its rules, and owner scoping.
 */

const endpoints: ReadonlyArray<HttpApiEndpoint.Top> = Object.values(AppApi.groups).flatMap((group) => Object.values(group.endpoints));
const agentEndpoints = endpoints.filter((endpoint) => endpoint.middlewares.has(AgentAuthenticated));
const sessionEndpoints = endpoints.filter((endpoint) => endpoint.middlewares.has(Authenticated));
const writes = endpoints.filter((endpoint) => endpoint.method !== "GET" && endpoint.method !== "HEAD");

let backend: TestBackend;
let ada: TestUser;
let validKey: string;
let revokedKey: string;

beforeAll(async () => {
  backend = await makeTestBackend();
  ada = backend.signIn("ada@example.com", "Ada");
  validKey = (await createAgentKey(backend, ada, "valid")).key;
  const revoked = await createAgentKey(backend, ada, "revoked");
  await backend.fetch(`/api/agent-keys/${revoked.agentKey.id}`, { method: "DELETE", headers: { cookie: ada.cookie } });
  revokedKey = revoked.key;
});
afterAll(() => backend.dispose());

let address = 0;
/**
 * One request to an endpoint, with ids that match nothing and a client
 * address of its own, so the failed key attempts these tests make never
 * spend the auth rate limit.
 */
const call = (endpoint: HttpApiEndpoint.Top, headers: Record<string, string>) =>
  backend.fetch(endpoint.path.replace(/:\w+/g, "no-such-id"), { method: endpoint.method, headers: { "x-client-ip": `198.51.100.${++address}`, ...headers } });

const unauthorized = async (response: Response) => ({ status: response.status, body: (await response.json()) as { _tag: string; message: string } });

describe("every endpoint", () => {
  test("is annotated for the docs and for agents: a summary and a description", () => {
    for (const endpoint of endpoints) {
      expect([endpoint.identifier, Context.getOrUndefined(endpoint.annotations, OpenApi.Summary)]).toEqual([endpoint.identifier, expect.any(String)]);
      expect([endpoint.identifier, Context.getOrUndefined(endpoint.annotations, OpenApi.Description)]).toEqual([endpoint.identifier, expect.any(String)]);
    }
  });

  test("is a 401 without a credential", async () => {
    expect(endpoints.length).toBeGreaterThan(0);
    for (const endpoint of endpoints) {
      const { status, body } = await unauthorized(await call(endpoint, {}));
      expect([endpoint.identifier, status, body._tag]).toEqual([endpoint.identifier, 401, "Unauthorized"]);
    }
  });
});

describe("every agent endpoint", () => {
  test("refuses a revoked key with the same 401, even next to a valid session", async () => {
    expect(agentEndpoints.length).toBeGreaterThan(0);
    for (const endpoint of agentEndpoints) {
      const { status, body } = await unauthorized(await call(endpoint, { authorization: `Bearer ${revokedKey}`, cookie: ada.cookie }));
      expect([endpoint.identifier, status, body.message]).toEqual([endpoint.identifier, 401, unknownAgentKeyMessage]);
    }
  });
});

describe("every session-only endpoint", () => {
  test("refuses an agent key: a valid key without the session is a 401", async () => {
    expect(sessionEndpoints.length).toBeGreaterThan(0);
    for (const endpoint of sessionEndpoints) {
      const { status } = await unauthorized(await call(endpoint, { authorization: `Bearer ${validKey}` }));
      expect([endpoint.identifier, status]).toEqual([endpoint.identifier, 401]);
    }
  });
});

describe("every write", () => {
  test("refuses the browser session when the request comes from another site, or from no page at all", async () => {
    expect(writes.length).toBeGreaterThan(0);
    for (const endpoint of writes) {
      for (const site of ["same-site", "cross-site", "none"]) {
        const { status, body } = await unauthorized(await call(endpoint, { cookie: ada.cookie, "sec-fetch-site": site }));
        expect([endpoint.identifier, site, status, body.message]).toEqual([endpoint.identifier, site, 401, crossSiteWriteMessage]);
      }
    }
  });

  test("refuses it too when a browser too old for Sec-Fetch-Site names another host in Origin", async () => {
    const own = new URL(backend.origin);
    const elsewhere = ["http://another-preview.localhost", `${own.protocol}//${own.host}.example`, `${own.protocol}//${own.hostname}:8080`, "null"];
    for (const endpoint of writes) {
      for (const origin of elsewhere) {
        const { status, body } = await unauthorized(await call(endpoint, { cookie: ada.cookie, origin }));
        expect([endpoint.identifier, origin, status, body.message]).toEqual([endpoint.identifier, origin, 401, crossSiteWriteMessage]);
      }
    }
  });

  test("takes the session from the site's own pages, by Sec-Fetch-Site or by Origin, and from clients that send neither", async () => {
    for (const endpoint of writes) {
      const fromOwnPages: ReadonlyArray<Record<string, string>> = [
        { cookie: ada.cookie, "sec-fetch-site": "same-origin" },
        { cookie: ada.cookie, origin: backend.origin },
        { cookie: ada.cookie },
      ];
      for (const headers of fromOwnPages) {
        const response = await call(endpoint, headers);
        expect([endpoint.identifier, response.status === 401]).toEqual([endpoint.identifier, false]);
      }
    }
  });

  test("never applies to an agent key: no other page can attach one", async () => {
    const fromElsewhere: ReadonlyArray<Record<string, string>> = [{ "sec-fetch-site": "cross-site" }, { origin: "http://another-preview.localhost" }];
    for (const endpoint of writes.filter((each) => agentEndpoints.includes(each))) {
      for (const from of fromElsewhere) {
        const response = await call(endpoint, { authorization: `Bearer ${validKey}`, ...from });
        expect([endpoint.identifier, response.status === 401]).toEqual([endpoint.identifier, false]);
      }
    }
  });
});

describe("every tool", () => {
  test("is cut from an agent endpoint: its title, description and hints are the endpoint's, and its path params are required inputs", async () => {
    const { result } = await rpcResult(await statelessRequest(backend, validKey, 1, "tools/list"));
    const listed = result.tools as ReadonlyArray<{ name: string; description: string; annotations: Record<string, unknown>; inputSchema: { required?: Array<string> } }>;
    expect(listed.map((tool) => tool.name).sort()).toEqual(Object.keys(AppToolkit.tools).sort());

    for (const tool of listed) {
      const endpoint = agentEndpoints.find((each) => each.identifier === tool.name);
      expect([tool.name, endpoint === undefined]).toEqual([tool.name, false]);
      expect(tool.description).toBe(Context.getOrUndefined(endpoint!.annotations, OpenApi.Description)!);
      expect(tool.annotations).toMatchObject({
        title: Context.getOrUndefined(endpoint!.annotations, OpenApi.Summary),
        readOnlyHint: endpoint!.method === "GET",
        destructiveHint: endpoint!.method === "DELETE",
      });
      const pathParams = [...endpoint!.path.matchAll(/:(\w+)/g)].map(([, name]) => name);
      expect(tool.inputSchema.required ?? []).toEqual(expect.arrayContaining(pathParams));
    }
  });
});
