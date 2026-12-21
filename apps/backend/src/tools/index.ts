import * as Effect from "effect/Effect";
import { Toolkit } from "effect/ai";
import { NotesToolkit, notesToolHandlers } from "./notes.ts";

/**
 * Every resource's MCP tools, served at /api/mcp. A new resource adds its
 * toolkit to the merge and spreads its handlers below, the way
 * controllers/index.ts lists the HTTP handler groups.
 */
export const AppToolkit = Toolkit.merge(NotesToolkit);

/**
 * The tool handlers as exactly the services the MCP server registers,
 * built once at init: each resource's handlers yield its domain service.
 */
export const AppToolHandlers = AppToolkit.toHandlers(
  Effect.gen(function* () {
    return { ...(yield* notesToolHandlers) };
  }),
);
