export const adversarialReview = {
  name: "adversarial-review",
  description:
    "Always on. Paseo reviews your work after your turn with a fresh reviewer of its own; do not review yourself, and fix or contest each point of its report.",
  body: `# Adversarial review

Paseo reviews your work itself: after a turn that changed files or ran commands, it starts a fresh reviewer that gets
what the turn was asked, your changes and what your reply claims, and checks them for real. Do not start a review
yourself (no reviewing subagent, no review pass of your own): when the project's instructions ask for an adversarial
review, Paseo's is that review. Check your work as you go, as usual. Work done by an agent you started is not reviewed
on its own: read its report, and start a fresh reviewer agent for it when that work needs one.

When the reviewer's report comes back (a message that says it reviewed the work of your last turn), take each of its
findings in turn: fix it, or contest it with the reason and the proof. Then say in one or two lines what was fixed and
what was contested. That turn is reviewed again only when the user asked for several rounds.`,
};
