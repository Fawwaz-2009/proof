import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as Match from "effect/Match";
import * as Result from "effect/Result";
import { Button } from "@/components/ui/button";
import { contractMutation, type ContractFailure } from "../../../../client/contract";
import { notesQueryKey } from "../-queries";

// Every failure destroyNote declares, by name. Add one to the contract and
// this stops compiling until the button knows what to say.
const failureText = (error: ContractFailure<"notes", "destroyNote">) =>
  Match.valueTags(error, {
    NotFound: () => "This note was already deleted.",
    Unauthorized: () => "Your session ended. Sign in again.",
    ValidationError: (failure) => failure.message,
  });

// Each button owns its mutation, so pending state is naturally per note:
// no shared "which id is deleting" bookkeeping, and a failure renders
// beside the button that caused it.
export function DeleteNoteButton({ id }: { id: string }) {
  const queryClient = useQueryClient();

  const destroyNote = useMutation({
    ...contractMutation("notes", "destroyNote"),
    onSuccess: (result) => {
      // A NotFound means someone else got there first: the list is stale either way.
      if (Result.isSuccess(result) || result.failure._tag === "NotFound") {
        void queryClient.invalidateQueries({ queryKey: notesQueryKey });
      }
    },
  });

  const outcome = destroyNote.data;
  // isError is only the unexpected now: transport, decoding, defects.
  const problem = destroyNote.isError ? "Could not delete the note." : outcome !== undefined && Result.isFailure(outcome) ? failureText(outcome.failure) : undefined;

  return (
    <span className="flex flex-col items-end gap-1">
      <Button type="button" variant="outline" size="sm" disabled={destroyNote.isPending} onClick={() => destroyNote.mutate({ params: { id } })}>
        {destroyNote.isPending ? "Deleting..." : "Delete"}
      </Button>
      {problem ? (
        <p className="max-w-48 text-right text-xs text-destructive" role="alert">
          {problem}
        </p>
      ) : null}
    </span>
  );
}
