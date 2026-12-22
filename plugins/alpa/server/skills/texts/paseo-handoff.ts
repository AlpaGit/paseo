export const paseoHandoff = {
  name: "paseo-handoff",
  description:
    'Hand the current task to another agent with full context. Use when the user says "handoff", "hand off" or "hand this to", or wants the task carried on by another agent or model, or elsewhere with a fresh context.',
  body: `# Handoff

Hand the task to a new agent with \`create_agent\`, then end your turn: never wait for it and never poll it. Its last
reply comes back to you as a notification when it settles.

1. Choose what it runs on. Call \`list_profiles\` first and read each profile's \`notes\`. If the user named a profile, a
   provider or a model, take it; else a profile whose notes fit this work; else run it as you do, on your own provider
   and model (\`get_agent_status\` on your own ID, \`PASEO_AGENT_ID\` in your shell, gives them). \`create_agent\` has no
   profile parameter: copy the profile's fields as \`list_profiles\` says, and leave out the absent ones. For another
   provider without a profile, find the model with \`list_providers\` and \`list_models\`, and its mode with
   \`inspect_provider\`. Tell the user in one line when no profile fits, or when what they named is not there or not
   available, and run on the closest one offered.
2. Choose where it works: your workspace, unless the user asks for a worktree. Then call \`create_workspace\` with
   \`isolation: "worktree"\` and a short \`branchName\` taken from the task, and pass its \`workspaceId\`. A worktree starts
   from a commit: what is not committed here is not there, so say in the brief where to find it.
3. Write a complete brief: the new agent knows nothing of this conversation. Use these sections, in this order, each
   one short and concrete:
   - Task: what to do, in one or two sentences, with the intent of the user's request kept. If the user asked only to
     investigate, the task says so and says to change nothing. A refactor is not a rewrite.
   - Context: why it matters and what the user wants in the end.
   - Files: every file and folder involved, by its full path, with what it is.
   - State: what is done, what is not, what runs or fails now (commands and their output, cut to what matters).
   - Tried: what was attempted and why it did not work.
   - Decisions: what was decided and must not be reopened, with the reason.
   - Done when: the acceptance criteria, each one checkable.
   - Constraints: the rules to follow (the project's instruction files by path, what must not change).
4. Start it with \`create_agent\`: the title \`[Handoff] <task>\` (60 characters at most) and the brief as \`initialPrompt\`.
   For an investigation, pass a planning or read-only mode as \`settings.modeId\` where the provider has one. Give your
   own agent ID in the brief only when the messages of this conversation add what the brief cannot: the new agent reads
   them with \`read_agent_history\`. When the task needs everything said here and stays on your model, \`fork_chat\` copies
   this chat whole instead.
5. Keep it your subagent: do not pass \`detached\`, and do not detach it through the CLI. Its answer says \`detached: false\`
   and \`subscribed: true\`; if it does not, tell the user its ID and its state rather than creating another one.
6. Tell the user in one or two lines which agent took the task over, on which model and in which workspace, that its
   report will come back here, and that it stays in your subagents until they detach it.
7. When its report arrives, tell the user in a few lines what it did and where things stand. The notification cuts a
   reply over 4,000 characters: read the rest with \`read_agent_history\`. Do not take the task back unless the user asks.`,
};
