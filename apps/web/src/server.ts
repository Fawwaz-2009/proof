import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import { httpsOnly } from "./server/https-only.ts";

/** The website Worker's entry: TanStack Start's own, behind https everywhere but the local dev server, which is plain http. */
export default createServerEntry(import.meta.env.DEV ? handler : { fetch: httpsOnly(handler.fetch) });
