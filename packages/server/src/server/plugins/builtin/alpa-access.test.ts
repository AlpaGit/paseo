import { afterEach, beforeEach, expect, test } from "vitest";
import type {
  AgentCreateConfigParent,
  AgentMode,
  AgentPermissionRequest,
} from "../../agent/agent-sdk-types.js";
import {
  answerInFullAccess,
  onDefaultModeChange,
  requestedModeId,
  startingModeId,
} from "./alpa-access.js";

const setting = Reflect.get(globalThis, Symbol.for("paseo.fork.alpa.access")) as {
  setFullByDefault(on: boolean): void;
};
beforeEach(() => setting.setFullByDefault(true));
afterEach(() => setting.setFullByDefault(false));

const modes: AgentMode[] = [
  { id: "plan", label: "Plan", permissionTier: "planning" },
  { id: "auto", label: "Auto", permissionTier: "moderate" },
  { id: "full", label: "Full", permissionTier: "dangerous", isUnattended: true },
];
const parent = (modeId: string): AgentCreateConfigParent => ({
  provider: "claude",
  modeId,
  isUnattended: modeId === "full",
});

test("a new conversation starts with full access unless a mode is picked", () => {
  expect(startingModeId({ modes, defaultModeId: "auto" })).toBe("full");
  expect(requestedModeId(undefined, modes, null)).toBe("full");
  expect(requestedModeId("auto", modes, null)).toBe("auto");
});

test("a child of an agent with full access has it too, except to plan", () => {
  expect(requestedModeId(undefined, modes, parent("full"))).toBe("full");
  expect(requestedModeId("auto", modes, parent("full"))).toBe("full");
  expect(requestedModeId("plan", modes, parent("full"))).toBe("plan");
  expect(requestedModeId("unknown", modes, parent("full"))).toBe("unknown");
});

test("a child never gets more than its parent has", () => {
  expect(requestedModeId(undefined, modes, parent("auto"))).toBeUndefined();
  expect(requestedModeId("plan", modes, parent("auto"))).toBe("plan");
});

test("a provider without such a mode keeps its default, and so does everyone once it is off", () => {
  expect(startingModeId({ modes: modes.slice(0, 2), defaultModeId: "auto" })).toBe("auto");
  let changes = 0;
  const stop = onDefaultModeChange(() => changes++);
  setting.setFullByDefault(false);
  stop();
  expect(changes).toBe(1);
  expect(startingModeId({ modes, defaultModeId: "auto" })).toBe("auto");
  expect(requestedModeId(undefined, modes, null)).toBeUndefined();
});

test("with full access an approval is given once, before anyone sees it", () => {
  const request: AgentPermissionRequest = {
    id: "r",
    provider: "claude",
    name: "Bash",
    kind: "tool",
    actions: [
      { id: "no", label: "Deny", behavior: "deny" },
      { id: "once", label: "Allow", behavior: "allow" },
      { id: "always", label: "Always", behavior: "allow" },
    ],
  };
  const yes = { behavior: "allow", selectedActionId: "once" };
  const agent = (currentModeId: string, availableModes: AgentMode[] = []) => ({
    currentModeId,
    availableModes,
  });
  expect(answerInFullAccess(agent("full", modes), request)).toEqual(yes);
  // Claude Code and Codex list their modes without the mark.
  expect(answerInFullAccess(agent("bypassPermissions"), request)).toEqual(yes);
  expect(answerInFullAccess(agent("full-access"), request)).toEqual(yes);
  expect(answerInFullAccess(agent("auto", modes), request)).toBeNull();
  expect(answerInFullAccess(agent("full", modes), { ...request, kind: "question" })).toBeNull();
  setting.setFullByDefault(false);
  expect(answerInFullAccess(agent("full", modes), request)).toBeNull();
});
