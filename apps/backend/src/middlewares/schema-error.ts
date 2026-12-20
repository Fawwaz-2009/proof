import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Multipart } from "effect/http";
import { HttpApiError, type HttpApiEndpoint } from "effect/http-api";
import { SchemaErrorHandler, ValidationError } from "../contracts/validation.ts";

const mebibyte = 1024 * 1024;

/** A limit as people and agents read it: "10 MB (10,485,760 bytes)". */
export const formatLimit = (limit: unknown) => {
  if (typeof limit !== "number") return String(limit);
  const megabytes = limit / mebibyte;
  return `${Number.isInteger(megabytes) ? megabytes : megabytes.toFixed(2)} MB (${limit.toLocaleString("en-US")} bytes)`;
};

/** The parser limits an endpoint declares with `HttpApiSchema.asMultipart`, if any. */
const multipartLimits = (endpoint: HttpApiEndpoint.Top) => {
  for (const { encoding } of endpoint.payload.values()) {
    if (encoding._tag === "Multipart") return encoding.limits;
  }
  return undefined;
};

/** What the multipart parser refused, in words, with the limit it hit; undefined for anything but a limit. */
const limitMessage = (error: Multipart.MultipartError, endpoint: HttpApiEndpoint.Top) => {
  const limits = multipartLimits(endpoint);
  switch (error.reason._tag) {
    case "FileTooLarge":
      return `The file is larger than the ${formatLimit(limits?.maxFileSize)} limit.`;
    case "BodyTooLarge":
      return `The request is larger than the ${formatLimit(limits?.maxTotalSize)} limit.`;
    case "FieldTooLarge":
      return `A field is larger than the ${formatLimit(limits?.maxFieldSize)} limit.`;
    case "TooManyParts":
      return `The request has more than ${limits?.maxParts ?? "the allowed number of"} parts.`;
    default:
      return undefined;
  }
};

/**
 * Turns a refused request into the typed 400 `ValidationError`, with a
 * message saying what was wrong, instead of an opaque defect: schema-decode
 * failures (payload shape, content-type filters) carry the checker's
 * message, and the multipart parser's limits, which it enforces mid-stream
 * and raises as a defect, name the limit that was hit, read from the
 * endpoint's own declaration. Wire alongside the other discharge-edge
 * layers.
 */
export const SchemaErrorHandlerLive = Layer.succeed(SchemaErrorHandler, (httpEffect, { endpoint }) =>
  httpEffect.pipe(
    Effect.mapError((error) =>
      HttpApiError.HttpApiSchemaError.is(error) ? new ValidationError({ message: error.cause.message || "The request payload is invalid." }) : error,
    ),
    Effect.catchDefect((defect) => {
      const message = Multipart.isMultipartError(defect) ? limitMessage(defect, endpoint) : undefined;
      return message === undefined ? Effect.die(defect) : Effect.fail(new ValidationError({ message }));
    }),
  ),
);
