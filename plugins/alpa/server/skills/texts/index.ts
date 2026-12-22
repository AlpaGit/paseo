import { agentsMd } from "./agents-md.js";
import { decisions } from "./decisions.js";
import { frontendDesign } from "./frontend-design.js";
import { hardcutoverFeature } from "./hardcutover-feature.js";
import { hardcutover } from "./hardcutover.js";
import { naturalWriting } from "./natural-writing.js";
import { orchestrator } from "./orchestrator.js";
import { parallelAgents } from "./parallel-agents.js";
import { paseoAdvisor } from "./paseo-advisor.js";
import { paseoCommittee } from "./paseo-committee.js";
import { paseoHandoff } from "./paseo-handoff.js";
import { quietWindows } from "./quiet-windows.js";
import { rust } from "./rust.js";
import { testing } from "./testing.js";
import { unfinishedWork } from "./unfinished-work.js";
import { windowsShell } from "./windows-shell.js";

/** The skills we ship, in the order an agent reads them. */
export const shippedSkills = [
  naturalWriting,
  unfinishedWork,
  frontendDesign,
  testing,
  rust,
  agentsMd,
  quietWindows,
  windowsShell,
  parallelAgents,
  // TEMP: add adversarialReview (./adversarial-review.ts), given to an agent whose work is
  // reviewed and absent elsewhere (waits for: the automatic review, another part of this plugin).
  decisions,
  paseoHandoff,
  paseoAdvisor,
  paseoCommittee,
  orchestrator,
  hardcutover,
  hardcutoverFeature,
];
