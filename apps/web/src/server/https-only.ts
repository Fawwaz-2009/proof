/** A year, for this host alone: nothing promised for subdomains, and no preload list, which is hard to leave. */
const Hsts = "max-age=31536000";

/**
 * A deployed site speaks https only. A plain-http request is sent to the same
 * address on https before anything else runs: a browser refuses the Secure
 * session cookie on an http page, so signing in there would quietly fail. The
 * port goes too, since Cloudflare also answers http on ones like 8080, where
 * https doesn't. Every https answer then tells the browser not to try http again.
 *
 * It wraps the website's own entry (server.ts), so it sees only what comes in
 * from outside. The backend is reached over the service binding, past this.
 */
export const httpsOnly =
  <Rest extends unknown[]>(handle: (request: Request, ...rest: Rest) => Response | Promise<Response>) =>
  async (request: Request, ...rest: Rest): Promise<Response> => {
    const url = new URL(request.url);
    if (url.protocol === "http:") {
      url.protocol = "https:";
      url.port = "";
      return new Response(null, { status: 308, headers: { location: url.href } });
    }
    const answer = await handle(request, ...rest);
    // A copy, because an answer passed on from the backend has headers that can't be changed.
    const response = new Response(answer.body, answer);
    response.headers.set("strict-transport-security", Hsts);
    return response;
  };
