import * as Schema from "effect/Schema";
import { HttpApiMiddleware } from "effect/http-api";

/** A request the contract's schemas refused, with the checker's message. Shared by every group. */
export class ValidationError extends Schema.TaggedError<ValidationError>()("ValidationError", { message: Schema.String }, { httpApiStatus: 400 }) {}

/**
 * Declares that a group turns refused requests (schema-decode failures,
 * multipart limits) into `ValidationError` (see middlewares/schema-error.ts).
 * It provides nothing to the handlers: it only translates failures.
 */
export class SchemaErrorHandler extends HttpApiMiddleware.Service<SchemaErrorHandler>()("api/SchemaErrorHandler", {
  error: ValidationError,
}) {}
