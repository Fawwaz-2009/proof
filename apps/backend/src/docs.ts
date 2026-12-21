/**
 * The API reference page, public on every stage, production included (see
 * docs/faq.md): it renders the contract, which the website's browser
 * bundle already ships, and every operation it lists still needs an agent
 * key or a session. Scalar loads from the jsDelivr CDN at a pinned
 * version, so the Worker bundle stays small (inlined, it is 3 MB).
 *
 * The page is the one Effect's `HttpApiScalar.layerCdn`
 * renders, with one change. Its script tag carries a Subresource
 * Integrity hash. The page is served through the website, on the same
 * origin as the session cookie, so a script that ran altered bytes could
 * act as whoever opened it (mint an agent key, read the answer). The
 * version pin alone does not prevent that, because the CDN or the path to
 * it could still serve other bytes. With the hash, the browser refuses any
 * bytes but these. "Try it" keeps working, because the page keeps its
 * origin.
 *
 * Upgrading Scalar: point `src` at the new version, then take the hash of
 * the bytes npm published (the file in the package tarball, which the
 * registry's own integrity covers):
 * `openssl dgst -sha384 -binary standalone.js | openssl base64 -A`.
 */
import * as Effect from "effect/Effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { OpenApi } from "effect/http-api";
import { AppApi } from "./contracts/index.ts";

export const DocsPath = "/api/docs";

/**
 * Scalar's standalone bundle as npm published it. jsDelivr serves the
 * tarball's own bytes at this path, while the `.min.js` path layerCdn uses
 * is jsDelivr's to rewrite.
 */
export const ScalarScript = {
  src: "https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.86.2/dist/browser/standalone.js",
  integrity: "sha384-YuOZ5jIbldSgSuttNfyeouw1g/AT8JOEM2ghjtTg9JAozxF7Ut4FOSqfQXp3LU33",
} as const;

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttribute = (text: string) => escape(text).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
/** JSON that is safe inside a script element: no "<" can close it, and no line terminator can break it. */
const scriptJson = (value: unknown) =>
  JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

const render = () => {
  const spec = OpenApi.fromApi(AppApi);
  const description = spec.info.description
    ? `<meta name="description" content="${escapeAttribute(spec.info.description)}"/>
    <meta name="og:description" content="${escapeAttribute(spec.info.description)}"/>`
    : "";
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${escape(spec.info.title)}</title>
    ${description}
    <meta name="viewport" content="width=device-width, initial-scale=1" />
  </head>
  <body>
    <div id="api-reference-container"></div>
    <script src="${ScalarScript.src}" integrity="${ScalarScript.integrity}" crossorigin="anonymous" referrerpolicy="no-referrer"></script>
    <script>
      window.Scalar.createApiReference(document.getElementById("api-reference-container"), {
        _integration: "html",
        content: ${scriptJson(spec)}
      })
    </script>
  </body>
</html>`;
};

let page: string | undefined;

/** Rendered once per isolate, on the first request, as layerCdn does. */
export const DocsRoutesLive = HttpRouter.add(
  "GET",
  DocsPath,
  Effect.sync(() => HttpServerResponse.html((page ??= render()))),
);
