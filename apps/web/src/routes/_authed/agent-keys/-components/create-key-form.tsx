import { useMutation, useQueryClient } from "@tanstack/react-query";
import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useState } from "react";
import { useForm } from "react-hook-form";
import * as Match from "effect/Match";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { contractMutation, type ContractFailure } from "../../../../client/contract";
import { agentKeysQueryKey } from "../-queries";

// Same rule as the contract's CreateAgentKeyInput, with messages for people.
const keyFormSchema = Schema.toStandardSchemaV1(
  Schema.Struct({
    name: Schema.String.check(
      Schema.isMinLength(1, { message: "Name the key after where it will live, e.g. laptop or CI." }),
      Schema.isMaxLength(100, { message: "Names are at most 100 characters." }),
    ),
  }),
);

type KeyFormValues = typeof keyFormSchema.Type;

const failureText = (error: ContractFailure<"agentKeys", "createAgentKey">) =>
  Match.valueTags(error, {
    Unauthorized: () => "Your session ended. Sign in again to create keys.",
    ValidationError: (failure) => failure.message,
  });

/**
 * Creates a key and shows its secret exactly once: the server keeps only a
 * hash, so this mutation's result is the one place the key ever exists in
 * the browser. It stays in memory with the mutation: never in the query
 * cache (which SSR dehydrates), the URL or storage, and it is gone once the
 * page is left.
 */
export function CreateKeyForm() {
  const queryClient = useQueryClient();
  const form = useForm<KeyFormValues>({ resolver: standardSchemaResolver(keyFormSchema), defaultValues: { name: "" } });
  const [copied, setCopied] = useState(false);

  const createKey = useMutation({
    ...contractMutation("agentKeys", "createAgentKey"),
    onSuccess: (result) => {
      if (Result.isFailure(result)) return;
      void queryClient.invalidateQueries({ queryKey: agentKeysQueryKey });
      form.reset();
      setCopied(false);
    },
  });

  const outcome = createKey.data;
  const created = outcome !== undefined && Result.isSuccess(outcome) ? outcome.success : undefined;
  const problem = createKey.isError ? "Could not create the key." : outcome !== undefined && Result.isFailure(outcome) ? failureText(outcome.failure) : undefined;

  // If the browser refuses the clipboard, the key stays selectable by hand.
  const copy = (key: string) =>
    navigator.clipboard.writeText(key).then(
      () => setCopied(true),
      () => setCopied(false),
    );

  return (
    <Card className="mt-8">
      <CardContent className="flex flex-col gap-4">
        <form onSubmit={form.handleSubmit((values) => createKey.mutate({ payload: { name: values.name.trim() } }))} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="key-name">Name</Label>
            <Input
              id="key-name"
              {...form.register("name")}
              aria-invalid={Boolean(form.formState.errors.name)}
              placeholder="laptop, CI, Claude Code..."
              autoComplete="off"
            />
            {form.formState.errors.name ? (
              <p className="text-sm text-destructive" role="alert">
                {form.formState.errors.name.message}
              </p>
            ) : null}
          </div>
          <div className="flex items-center gap-3">
            <Button type="submit" disabled={createKey.isPending}>
              {createKey.isPending ? "Creating..." : "Create key"}
            </Button>
            {problem ? (
              <p className="text-sm text-destructive" role="alert">
                {problem}
              </p>
            ) : null}
          </div>
        </form>

        {created ? (
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 dark:border-amber-800 dark:bg-amber-950/40" role="status">
            <p className="text-sm font-semibold">Copy “{created.agentKey.name}” now. It is shown once: only a fingerprint is stored.</p>
            <div className="mt-3 flex items-center gap-2">
              <code data-testid="new-agent-key" className="min-w-0 flex-1 rounded-md bg-white px-3 py-2 font-mono text-xs break-all select-all dark:bg-zinc-900">
                {created.key}
              </code>
              <Button type="button" variant="outline" size="sm" onClick={() => void copy(created.key)}>
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
