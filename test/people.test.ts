import { describe, expect, test } from "bun:test";
import { authorLabel, readPeople } from "../web/editor/people";

const people = new Map([
  ["u_1", { name: "Marina Souza", email: "marina@deco.cx", image: null }],
  ["u_2", { name: null, email: "joao@deco.cx", image: null }],
]);

describe("publish dialog author", () => {
  test("a Studio user id shows the member's name, or the email's local part", () => {
    expect(authorLabel("u_1", people)).toBe("Marina Souza");
    expect(authorLabel("u_2", people)).toBe("joao");
  });
  test("legacy email authors: the member's name, else the local part", () => {
    expect(authorLabel("marina@deco.cx", people)).toBe("Marina Souza");
    expect(authorLabel("other@x.com", people)).toBe("other");
  });
  test("unknown ids and empty authors are omitted, never shown raw", () => {
    expect(authorLabel("u_unknown", people)).toBeNull();
    expect(authorLabel("u_1", new Map())).toBeNull();
    expect(authorLabel("", people)).toBeNull();
    expect(authorLabel(null, people)).toBeNull();
  });
  test("readPeople: 200 maps, 403/404 empty, 5xx rejects", async () => {
    const ok = await readPeople(async () => ({ status: 200, body: { people: { u_1: { name: "A", email: null, image: null } } } }));
    expect(ok.get("u_1")?.name).toBe("A");
    expect((await readPeople(async () => ({ status: 403, body: null }))).size).toBe(0);
    await expect(readPeople(async () => ({ status: 502, body: null }))).rejects.toThrow("HTTP 502");
  });
});
