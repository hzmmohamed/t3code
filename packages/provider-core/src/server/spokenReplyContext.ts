/** Context key for the spoken-reply note; the server replaces this entry rather than adding another. */
export const SPOKEN_REPLY_CONTEXT_KEY = "t3_spoken_reply";

export const SPOKEN_REPLY_INSTRUCTIONS =
  "The user is driving and will hear your reply through text-to-speech. They glance at the screen rarely. Reply in a few short spoken sentences: what you did, what you found, and what you need from them. No tables, code blocks, file paths, URLs or long lists unless asked; describe changes instead of showing them. Ask at most one question, phrased so it can be answered aloud; if you use a question tool, keep its options short and speakable. Keep working as you normally would; this changes only how you report.";

export const SPOKEN_REPLY_ENDED_INSTRUCTIONS =
  "The user is back at a screen. Format replies normally again.";

export interface SpokenStateMessage {
  readonly spoken?: boolean | undefined;
  readonly createdAt: string;
}

/**
 * Derives the spoken-reply note from the thread's two most recent user messages (newest first).
 * `updatedAt` is the latest message's `createdAt`, so the digest stays stable across
 * server-started runs and the note is not resent when nothing changed.
 */
export function spokenReplyContextEntry(
  latest: SpokenStateMessage | undefined,
  previous: SpokenStateMessage | undefined,
): { key: string; text: string; updatedAt: string } | undefined {
  if (latest === undefined) return undefined;
  if (latest.spoken === true) {
    return {
      key: SPOKEN_REPLY_CONTEXT_KEY,
      text: SPOKEN_REPLY_INSTRUCTIONS,
      updatedAt: latest.createdAt,
    };
  }
  if (previous?.spoken === true) {
    return {
      key: SPOKEN_REPLY_CONTEXT_KEY,
      text: SPOKEN_REPLY_ENDED_INSTRUCTIONS,
      updatedAt: latest.createdAt,
    };
  }
  return undefined;
}
