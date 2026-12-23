import { useComposer } from "@getpaseo/plugin/client";
import { useEffect, useRef } from "react";
import { DRAFT_KEY } from "../../shared/switch/contracts.js";
import type { SwitchSource } from "./state.js";

/** Puts what the user had begun to write in a1pa into the composer, once. */
export function createDraft({ useSwitch }: SwitchSource) {
  return function Draft() {
    const composer = useComposer();
    const isHere = useSwitch()?.stage === "done";
    const draft = composer.agent.metadata[DRAFT_KEY];
    const taken = useRef(false);
    useEffect(() => {
      if (!isHere || typeof draft !== "string" || taken.current || composer.prompt !== "") return;
      taken.current = true;
      composer.setPrompt(draft);
      composer.setMetadata({ [DRAFT_KEY]: null }).catch((error: unknown) => {
        console.warn("[switch] a draft is still marked as waiting", error);
      });
    }, [composer, draft, isHere]);
    return null;
  };
}
