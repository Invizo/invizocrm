"use client";

import { useCallback, useState } from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useToast } from "@/components/invizo/ui/toast";
import { messageOf, RequestError } from "@/lib/http/client";

/** Runs a change: marks it busy, keeps field errors for the form, says when it is done and refreshes what it affects. */
export function useSave<Input = void, Output = unknown>(
  save: (input: Input) => Promise<Output>,
  options: {
    done?: string | ((output: Output, input: Input) => string | null);
    refresh?: QueryKey[];
    onDone?: (output: Output, input: Input) => void;
    quiet?: boolean;
  } = {},
) {
  const notify = useToast();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<RequestError | null>(null);
  const run = async (input: Input): Promise<Output | undefined> => {
    setBusy(true);
    setError(null);
    try {
      const output = await save(input);
      await Promise.all((options.refresh ?? []).map((queryKey) => client.invalidateQueries({ queryKey })));
      const done = typeof options.done === "function" ? options.done(output, input) : options.done;
      if (done) notify(done);
      options.onDone?.(output, input);
      return output;
    } catch (thrown) {
      const failure = thrown instanceof RequestError ? thrown : new RequestError(500, "failed", messageOf(thrown));
      setError(failure);
      // A form shows errors beside its fields; everything else says them in a toast.
      if (!options.quiet) notify(failure.message, "error");
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  return { run, busy, error, fields: error?.fields ?? {}, clear: useCallback(() => setError(null), []) };
}
