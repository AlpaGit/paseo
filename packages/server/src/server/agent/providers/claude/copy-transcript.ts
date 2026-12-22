import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { open, rm } from "node:fs/promises";
import path from "node:path";
import { copyTranscriptForFork } from "@anthropic-ai/claude-agent-sdk";

/** Claude Code writes its transcript in batches about 100 ms apart: a running turn's last ones wait. */
export const TRANSCRIPT_WRITE_DELAY_MS = 300;

/**
 * Copies a session's transcript beside it under a new session id, which it returns. The bytes are
 * streamed: a transcript can weigh hundreds of megabytes. `beforeMessageId` is the first message
 * left out. Claude Code itself closes a tool call that the copy caught without its result.
 */
export async function copyClaudeTranscript(
  transcriptPath: string,
  beforeMessageId: string | null,
): Promise<string> {
  const sessionId = randomUUID();
  const copyPath = path.join(path.dirname(transcriptPath), `${sessionId}.jsonl`);
  const source = await open(transcriptPath, "r");
  try {
    const { size } = await source.stat();
    const copy = await open(copyPath, "wx");
    try {
      const destination = copy.createWriteStream();
      const closed = once(destination, "close");
      // Up to its size now: a running turn goes on writing.
      const chunks: AsyncIterable<Buffer> = source.createReadStream({
        end: Math.max(size - 1, 0),
        autoClose: false,
      });
      let hasPrompt = false;
      async function* readChunks() {
        for await (const chunk of chunks) {
          hasPrompt ||= chunk.includes('"type":"user"');
          yield chunk;
        }
      }
      const [result] = await Promise.all([
        copyTranscriptForFork(readChunks(), destination, {
          sessionId,
          ...(beforeMessageId ? { before: beforeMessageId } : {}),
        }),
        closed,
      ]);
      if (beforeMessageId && !result.wasCut) {
        throw new Error(`Message ${beforeMessageId} is not in the Claude session`);
      }
      if (!hasPrompt) throw new Error("The Claude session holds no message yet");
      return sessionId;
    } catch (error) {
      await copy.close().catch(() => undefined);
      await rm(copyPath, { force: true });
      throw error;
    }
  } finally {
    await source.close();
  }
}
