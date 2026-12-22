export const paseoCommittee = {
  name: "paseo-committee",
  description:
    "Form a committee of two agents with contrasting views to weigh a hard decision, a plan or a root cause. Use when the user asks for a committee, a debate or a consensus between agents, or when you are stuck, looping or facing a hard planning problem.",
  body: `# Committee

Two agents with contrasting views weigh the same question, from a fresh context, then converge.

1. Call \`list_profiles\` and read each profile's \`notes\`. If the user named profiles, take those. Else take two whose
   notes fit this question (planning, research, root cause, review), from different providers when possible: the contrast
   is the point. When fewer than two fit, find the missing one with \`list_providers\` and \`list_models\`: another provider,
   or other strengths, with a high reasoning effort (\`settings.thinkingOptionId\`) where the model takes one, and tell the
   user. With a single model, run both agents on it and say so in one line: their stances still differ. \`create_agent\`
   has no profile parameter: copy the profile's fields as \`list_profiles\` says.
2. Give both the same neutral brief (the problem rather than your solution, the facts, the files by their full path,
   the constraints) and a different stance each: one argues for the simplest change and one for the most robust, or one
   designs and one attacks the design. Do not give them your agent ID, and do not use \`fork_chat\`: this conversation's
   messages carry its reasoning. Neither changes files (a planning or read-only mode as \`settings.modeId\` where the
   provider has one), and each gives its position as its reply, without asking to leave plan mode. End both briefs with:
   "This is analysis only. Do NOT edit, create, or delete any files. Do NOT write code."
3. Start both with \`create_agent\` in the same turn, titled \`[Committee] <question>\` (60 characters at most), as your
   subagents, then end your turn: never wait for them, never poll them and never hurry them. A model can reason for half
   an hour.
4. Each report comes as its own notification, cut at 4,000 characters: read the rest with \`read_agent_history\`. While
   only one is in, end your turn: the other one wakes you.
5. Once both are in, send each one, with \`send_agent_prompt\`, the points where the other disagrees, and ask it to answer
   each: keep, concede or refine. Their answers come back one by one as well. Go on while their positions still move
   closer.
6. Give the user the consensus, where they still differ and why, and your own recommendation.`,
};
