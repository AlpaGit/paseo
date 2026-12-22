export const paseoAdvisor = {
  name: "paseo-advisor",
  description:
    'Ask one other agent for a second opinion on a question, a plan or a change. Use when the user says "advisor", "second opinion" or "what does X think", or wants an outside view or another model\'s take without delegating the work itself.',
  body: `# Second opinion

Ask one other agent for an independent view, then go on with your work or end your turn: its answer comes back to you
as a notification. It gives a judgment, it does not drive the work.

1. Call \`list_profiles\` and read each profile's \`notes\`. If the user named a profile, take it. Else take one whose notes
   fit this question, from another provider than yours when several fit. When none fits, choose a model with
   \`list_providers\` and \`list_models\`: from another provider when one is there, else another model, else your own (a fresh
   agent still reads without your reasoning), with a high reasoning effort (\`settings.thinkingOptionId\`) where the model
   takes one, and tell the user. \`create_agent\` has no profile parameter: copy the profile's fields as \`list_profiles\`
   says.
2. Brief it without your conclusion: the question, the facts, the files it needs by their full path, what was tried and
   what it gave, the constraints. Do not say what you think or what you expect it to find: a reviewer handed the answer
   tends to confirm it. Do not give it your agent ID, and do not use \`fork_chat\`: this conversation's messages carry its
   reasoning.
3. Ask it to recommend, with its reasons, not to act: it changes no file and runs nothing that changes anything (a
   planning or read-only mode as \`settings.modeId\` where the provider has one), and gives its recommendation as its
   reply, without asking to leave plan mode. End the brief with: "This is analysis only. Do NOT edit, create, or delete
   any files. Do NOT write code."
4. When the user's request names another skill (\`/unslop\`, \`/skill:unslop\` or \`$unslop\`), the other agent runs it, not
   you. Tell it in the brief: "Load the \`<name>\` skill before doing anything else and use it on this task", with the rest
   of the user's words as that skill's input.
5. Start it with \`create_agent\`, titled \`[Advisor] <topic>\` (60 characters at most), as your subagent. Never wait for it
   and never poll it.
6. When its report arrives (cut at 4,000 characters: \`read_agent_history\` gives the rest), give the user its
   recommendation, where it agrees with yours, where it differs and why, and what you suggest now. If the user wants to
   keep asking it, write to it with \`send_agent_prompt\` (its ID is in the notification) rather than starting another
   one, and archive it with \`archive_agent\` when they are done with it or the subject changes.`,
};
