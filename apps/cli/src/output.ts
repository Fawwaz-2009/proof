import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/**
 * Prints a result: readable text by default, or with `--json` the value
 * encoded through its contract schema, exactly as the API sends it, one
 * document per line for scripts and agents.
 */
export const printResult = <S extends Schema.Constraint>(json: boolean, schema: S, value: NoInfer<S["Type"]>, human: (value: S["Type"]) => string) =>
  json ? Schema.encodeEffect(Schema.fromJsonString(Schema.toCodecJson(schema)))(value).pipe(Effect.flatMap((output) => Console.log(output))) : Console.log(human(value));
