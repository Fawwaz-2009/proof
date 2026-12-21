import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as Match from "effect/Match";
import * as Result from "effect/Result";
import { Button } from "@/components/ui/button";
import { contractMutation, type ContractFailure } from "../../../../client/contract";
import { agentKeysQueryKey } from "../-queries";

const failureText = (error: ContractFailure<"agentKeys", "revokeAgentKey">) =>
  Match.valueTags(error, {
    NotFound: () => "This key no longer exists.",
    Unauthorized: () => "Your session ended. Sign in again.",
    ValidationError: (failure) => failure.message,
  });

/** Revoking is immediate: the next request with the key is a 401, over every door. */
export function RevokeKeyButton({ id }: { id: string }) {
  const queryClient = useQueryClient();
  const revokeKey = useMutation({
    ...contractMutation("agentKeys", "revokeAgentKey"),
    onSuccess: (result) => {
      // A NotFound means the key is gone already: the list is stale either way.
      if (Result.isSuccess(result) || result.failure._tag === "NotFound") {
        void queryClient.invalidateQueries({ queryKey: agentKeysQueryKey });
      }
    },
  });

  const outcome = revokeKey.data;
  const problem = revokeKey.isError ? "Could not revoke the key." : outcome !== undefined && Result.isFailure(outcome) ? failureText(outcome.failure) : undefined;

  return (
    <span className="flex flex-col items-end gap-1">
      <Button type="button" variant="outline" size="sm" disabled={revokeKey.isPending} onClick={() => revokeKey.mutate({ params: { id } })}>
        {revokeKey.isPending ? "Revoking..." : "Revoke"}
      </Button>
      {problem ? (
        <p className="max-w-48 text-right text-xs text-destructive" role="alert">
          {problem}
        </p>
      ) : null}
    </span>
  );
}
