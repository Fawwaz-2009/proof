import { describe, expect, test } from "bun:test";
import { CliFailure, type ContractFailures } from "../src/errors.ts";

/**
 * The CLI's exit codes cover the contract's errors by type: the check is
 * the compiler's, so this file passes `bun run typecheck` only while a
 * contract error left out of the table fails to compile.
 */
describe("exit codes", () => {
  test("every error the contract declares needs one: a table without ValidationError does not compile", () => {
    const fail = (exitCode: number) => () => new CliFailure({ exitCode, message: "" });
    // @ts-expect-error ValidationError is a contract error, so the table must give it an exit code.
    const incomplete: ContractFailures = { NotFound: fail(3), Unauthorized: fail(4) };
    expect(Object.keys(incomplete)).toHaveLength(2);
  });
});
