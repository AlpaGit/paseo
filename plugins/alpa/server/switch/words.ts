import path from "node:path";
import type { Conversation, Waiting } from "../import/format.js";

/**
 * Said to an agent that came from a1pa each time it opens, in its instructions: what it remembers
 * names the tools of a1pa. The same words each time, so that its cache holds.
 */
export const NEW_NAMES = `This conversation began in a1pa and goes on in Paseo, another app on this computer. Your tools do the same things under other names:
- start_chat is create_agent; message_chat is send_agent_prompt; read_chat is read_agent_history, or get_agent_status for its state; list_chats is list_agents; stop_chat is cancel_agent, and archive_agent to end one for good.
- set_wake is create_heartbeat; remove_wake is delete_heartbeat; schedule_chat is create_schedule; unschedule_chat is delete_schedule.
- recall is read_agent_history with no agent named.
- list_scripts, start_script and stop_script are list_workspace_scripts, start_workspace_script and stop_workspace_script.
- ask, goal, fork_chat, room_post, room_read, room_members, discord, generate_image and show_image keep their names.
The chat ids you know from a1pa (16 hexadecimal digits) work wherever an agent id is asked. What a1pa ran for you in the background stopped with it.`;

const CUT = `Your last turn was cut short when this conversation moved from a1pa to Paseo; nothing was lost: go on where you left off. An action that turn started may have finished, or may still be running: before you repeat one that changes something, check whether it already took effect, and never do it twice.`;
const WAITING = `This conversation moved from a1pa to Paseo before you could answer the last message above: answer it now.`;

/** Asked in a1pa of a turn that the way back cut here; `asked` is what it was answering. */
export function cutHereWords(asked: readonly string[]): string {
  return `This conversation came back from Paseo to a1pa in the middle of a turn. It was answering this:

${asked.join("\n\n")}

Go on with it. What that turn started may have finished: check before you do anything twice.`;
}

/** Whether a turn only took up what a1pa keeps as its own to do. */
export function isResume(text: string): boolean {
  return text === CUT || text === WAITING;
}

/** What takes up the turn a1pa left; null when it left none. */
export function resumeWords({ cut, waiting }: Conversation): string | null {
  if (cut) return CUT;
  return waiting.length > 0 ? WAITING : null;
}

/** A message with the files joined to it, which stay where a1pa keeps them. */
export function withFiles({ text, files }: Waiting, folder: string): string {
  if (files.length === 0) return text;
  const lines = files.map(([id, name]) => `[Attached file ${name}: ${path.join(folder, id)}]`);
  return [text, lines.join("\n")].filter(Boolean).join("\n\n");
}
