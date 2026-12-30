// The chat's draft key (src/cms/draft-keys.ts): made in the tab, only its hash on the socket, bound for a limited life.
import { describe, expect, test } from "bun:test";
import { bindKey, DRAFT_KEY, draftKeyHash, KEY_HASH, KEY_LIFE_S, KEY_ROTATE_S, keyAlive, keyClaim, newDraftKey } from "../../src/cms/draft-keys";

describe("draft keys", () => {
  test("a key is 256 random bits; its hash is SHA-256 hex, and only that leaves the tab", async () => {
    const [a, b] = [newDraftKey(), newDraftKey()];
    expect(a).toMatch(DRAFT_KEY);
    expect(a).not.toBe(b);
    const h = await draftKeyHash(a);
    expect(h).toMatch(KEY_HASH);
    expect(h).toBe(await draftKeyHash(a));
    expect(h).not.toContain(a.slice(3));
  });

  test("keyClaim takes only a hex hash and an integer start", () => {
    const hash = "a".repeat(64);
    expect(keyClaim({ hash, since: 10 })).toEqual({ hash, since: 10 });
    expect(keyClaim({ hash: "dk_x", since: 10 })).toBeNull();
    expect(keyClaim({ hash, since: 1.5 })).toBeNull();
    expect(keyClaim({ hash })).toBeNull();
    expect(keyClaim("x")).toBeNull();
    expect(keyClaim(null)).toBeNull();
  });

  test("bindKey: a fresh key binds; an old one, or one far in the future, does not; a reconnect keeps the oldest start", () => {
    const hash = "b".repeat(64);
    const now = 1_000_000;
    expect(bindKey({ hash, since: now - 10 }, now)).toEqual({ hash, since: now - 10 });
    expect(bindKey({ hash, since: now - KEY_LIFE_S }, now)).toBeNull();
    expect(bindKey({ hash, since: now + 30 }, now)).toEqual({ hash, since: now });
    expect(bindKey({ hash, since: now + 3600 }, now)).toBeNull();
    expect(bindKey({ hash, since: now }, now, now - 100)).toEqual({ hash, since: now - 100 });
    expect(bindKey({ hash, since: now }, now, now - KEY_LIFE_S - 1)).toBeNull();
  });

  test("a key lives KEY_LIFE_S from its start; the tab rotates before that", () => {
    expect(KEY_ROTATE_S).toBeLessThan(KEY_LIFE_S);
    expect(keyAlive({ hash: "c".repeat(64), since: 100 }, 100 + KEY_LIFE_S - 1)).toBe(true);
    expect(keyAlive({ hash: "c".repeat(64), since: 100 }, 100 + KEY_LIFE_S)).toBe(false);
  });
});

describe("a tab's here message (src/cms/watch.ts tabMessage)", () => {
  test("keeps a valid key claim, drops anything else, never a raw key", async () => {
    const { tabMessage } = await import("../../src/cms/watch");
    const hash = "d".repeat(64);
    const base = { t: "here", draft: "d1", page: null, section: null, idle: 0, relay: true };
    expect(tabMessage(JSON.stringify({ ...base, key: { hash, since: 5 } }))?.key).toEqual({ hash, since: 5 });
    expect(tabMessage(JSON.stringify({ ...base, key: { hash: newDraftKey(), since: 5 } }))?.key).toBeUndefined();
    expect(tabMessage(JSON.stringify({ ...base, key: "x" }))?.key).toBeUndefined();
  });
});
