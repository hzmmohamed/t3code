import { assert, describe, it } from "@effect/vitest";

import {
  SPOKEN_REPLY_CONTEXT_KEY,
  SPOKEN_REPLY_ENDED_INSTRUCTIONS,
  SPOKEN_REPLY_INSTRUCTIONS,
  spokenReplyContextEntry,
} from "./spokenReplyContext.ts";

describe("spokenReplyContextEntry", () => {
  it("latest spoken → driving note", () => {
    assert.deepStrictEqual(
      spokenReplyContextEntry({ spoken: true, createdAt: "t2" }, { createdAt: "t1" }),
      { key: "t3_spoken_reply", text: SPOKEN_REPLY_INSTRUCTIONS, updatedAt: "t2" },
    );
  });

  it("latest unspoken after spoken → ended note", () => {
    assert.deepStrictEqual(
      spokenReplyContextEntry({ createdAt: "t3" }, { spoken: true, createdAt: "t2" }),
      { key: SPOKEN_REPLY_CONTEXT_KEY, text: SPOKEN_REPLY_ENDED_INSTRUCTIONS, updatedAt: "t3" },
    );
  });

  it("two unspoken → nothing", () => {
    assert.strictEqual(
      spokenReplyContextEntry({ createdAt: "t3" }, { createdAt: "t2" }),
      undefined,
    );
  });

  it("no messages → nothing", () => {
    assert.strictEqual(spokenReplyContextEntry(undefined, undefined), undefined);
  });

  it("note fits Codex 4000-byte cap", () => {
    assert.isTrue(new TextEncoder().encode(SPOKEN_REPLY_INSTRUCTIONS).length < 4000);
  });
});
