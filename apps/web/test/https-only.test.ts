import { describe, expect, test } from "bun:test";
import { httpsOnly } from "../src/server/https-only.ts";

/** A deployed site over plain http sends people to https, and over https tells the browser to stay there. */

const site = (answer: () => Response) => {
  const handled: string[] = [];
  const fetch = httpsOnly((request) => {
    handled.push(request.url);
    return answer();
  });
  return { fetch, handled };
};

describe("httpsOnly", () => {
  test("a plain-http request goes to the same address on https, before anything else runs", async () => {
    const { fetch, handled } = site(() => new Response("page"));
    const response = await fetch(new Request("http://proof.test/join/abc?from=mail&x=%20y"));
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe("https://proof.test/join/abc?from=mail&x=%20y");
    expect(handled).toEqual([]);
  });

  test("a write is sent on too, and an http port isn't kept", async () => {
    const { fetch, handled } = site(() => new Response("page"));
    const response = await fetch(new Request("http://proof.test:8080/api/auth/sign-in/email-otp", { method: "POST", body: "{}" }));
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe("https://proof.test/api/auth/sign-in/email-otp");
    expect(handled).toEqual([]);
  });

  test("an https request isn't redirected, and its answer is passed on whole with HSTS for this host alone", async () => {
    const { fetch } = site(() => {
      const headers = new Headers({ "content-type": "text/plain" });
      headers.append("set-cookie", "a=1; Secure");
      headers.append("set-cookie", "b=2; Secure");
      return new Response("page", { status: 201, headers });
    });
    const response = await fetch(new Request("https://proof.test/home"));
    expect(response.status).toBe(201);
    expect(await response.text()).toBe("page");
    expect(response.headers.get("content-type")).toBe("text/plain");
    expect(response.headers.getSetCookie()).toEqual(["a=1; Secure", "b=2; Secure"]);
    expect(response.headers.get("strict-transport-security")).toBe("max-age=31536000");
  });

  test("the app's own redirects still work, though their headers can't be changed in place", async () => {
    const { fetch } = site(() => Response.redirect("https://proof.test/login", 307));
    const response = await fetch(new Request("https://proof.test/home"));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://proof.test/login");
    expect(response.headers.has("strict-transport-security")).toBe(true);
  });
});
