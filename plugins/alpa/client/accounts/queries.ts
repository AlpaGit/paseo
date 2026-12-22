import { useRpc } from "@getpaseo/plugin/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import type { z } from "zod";
import { listAccounts } from "../../shared/accounts/contracts.js";

const ACCOUNTS = "accounts";
const REFRESH_MS = 2_000;

type Request = z.input<typeof listAccounts.input>;

function accountsKey({ agentId, model, kind, asked }: Request) {
  return [ACCOUNTS, agentId ?? null, model ?? null, kind ?? null, asked ?? false];
}

/** The host caches usage itself; asking again when a surface opens costs one local call. */
export function useAccounts(request: Request) {
  const list = useRpc(listAccounts);
  return useQuery({
    queryKey: accountsKey(request),
    queryFn: () => list(request),
    staleTime: 60_000,
    // Only while the host is still reading, which starts a CLI for each Google account.
    refetchInterval: (query) => (query.state.data?.refreshing ? REFRESH_MS : false),
  });
}

/** Has the host read the numbers of a list already on screen, now that the user looks at them. */
export function useAskForUsage(): (request: Request) => void {
  const list = useRpc(listAccounts);
  const client = useQueryClient();
  return useCallback(
    (request) => {
      const queryFn = () => list({ ...request, asked: true });
      // A failure is the query's own state.
      void client
        .fetchQuery({ queryKey: accountsKey(request), queryFn, staleTime: 0 })
        .catch(() => undefined);
    },
    [client, list],
  );
}

export function useRefreshAccounts(): () => Promise<void> {
  const client = useQueryClient();
  return useCallback(() => client.invalidateQueries({ queryKey: [ACCOUNTS] }), [client]);
}
