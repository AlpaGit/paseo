import { useRpc } from "@getpaseo/plugin/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { listAllowedChats, removeAllowedChat } from "../../shared/discord/contracts.js";

const ALLOWED = ["discord.allowed"];

/** The chats that send without asking. The host decides; this only shows it. */
export function useAllowedChats(isWanted = true) {
  const list = useRpc(listAllowedChats);
  return useQuery({
    queryKey: ALLOWED,
    queryFn: () => list({}),
    enabled: isWanted,
    staleTime: 5_000,
  });
}

export function useRefreshAllowedChats(): () => Promise<void> {
  const client = useQueryClient();
  return useCallback(() => client.invalidateQueries({ queryKey: ALLOWED }), [client]);
}

export function useRemoveAllowedChat(): (agentId: string) => Promise<void> {
  const remove = useRpc(removeAllowedChat);
  const refresh = useRefreshAllowedChats();
  return useCallback(
    async (agentId) => {
      await remove({ agentId });
      await refresh();
    },
    [refresh, remove],
  );
}
