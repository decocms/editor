// The "Site data" screen (web/editor/site-data.tsx): the keys, the private key shown once, the code, the allowed hosts and
// what the person confirms, and a message for each refusal in both languages.
import { createRoot, useDom } from "./dom";
import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { keyPairs, SiteData, type SiteDataApi } from "../web/editor/site-data";
import { dataError } from "../web/editor/site-data-errors";
import { setLocale } from "../web/i18n/locale-store";

useDom();
type Root = ReturnType<typeof createRoot>;
let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  localStorage.clear();
  setLocale("en");
});

const PRIVATE = "header.private-payload.signature";
const pair = { kid: "k1", iat: 1767225600, analyticsSiteId: "s123", publicKey: "header.public-payload.signature" };
const POLICY = { canWrite: true, source: "saved", hosts: ["acme.com"], enforce: false as boolean | null, updatedAt: "t1", refused: { state: "ok", days: 7, hosts: [] as unknown[] } as Record<string, unknown> };
type Saved = Parameters<SiteDataApi["saveHosts"]>[0];

function fake(over: Partial<SiteDataApi> & { tokens?: unknown[]; policy?: Partial<typeof POLICY> } = {}) {
  const state = { tokens: over.tokens ?? [pair], policy: { ...POLICY, ...over.policy }, created: 0, saves: [] as Saved[], opened: 0 };
  const { tokens: _, policy: __, ...calls } = over;
  const api: SiteDataApi = {
    keys: async () => ({ status: 200, body: { site: "acme", tokens: state.tokens } }),
    createKeys: async () => {
      state.created++;
      state.tokens = [...state.tokens, { ...pair, kid: `n${state.created}`, iat: pair.iat + state.created }];
      return { status: 200, body: { privateKey: PRIVATE, publicKey: pair.publicKey } };
    },
    hosts: async () => ({ status: 200, body: state.policy }),
    saveHosts: async (c) => {
      state.saves.push(c);
      const { refused: _r, ...p } = state.policy;
      return { status: 200, body: { ...p, hosts: c.hosts, enforce: c.enforce, updatedAt: "t2" } };
    },
    openEditor: null,
    ...calls,
  };
  return { api, state };
}
async function show(api: SiteDataApi, canManage = true) {
  const el = document.body.appendChild(document.createElement("div"));
  root = createRoot(el);
  await act(async () => root!.render(<SiteData site="acme" api={api} canManage={canManage} />));
  await act(async () => {});
}
const text = () => document.body.textContent ?? "";
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].filter((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim() === name).at(-1) ?? null;
const click = async (name: string) => {
  const b = button(name);
  if (!b) throw new Error(`no button ${name}`);
  await act(async () => b.click());
};
const type = (value: string) =>
  act(async () => {
    const el = document.getElementById("data-host") as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("the keys", () => {
  test("one button creates both; the private one shows once and stays nowhere", async () => {
    const { api, state } = fake({ tokens: [] });
    await show(api);
    expect(text()).toContain("No keys yet");
    expect(text()).not.toContain("Code to paste");
    await click("Create the keys");
    expect(state.created).toBe(1);
    expect(document.querySelector("[data-testid=private-key]")!.textContent).toContain(PRIVATE);
    expect(text()).toContain("server secret");
    // The code names the secret, never its value; the browser code has the public key.
    const code = [...document.querySelectorAll("pre")].map((p) => p.textContent).join("\n");
    expect(code).toContain("privateKey: process.env.DECO_PRIVATE_KEY");
    expect(code).toContain(`publicKey: "${pair.publicKey}"`);
    expect(code).toContain('from "@decocms/blocks/analytics/client"');
    expect(code).not.toContain(PRIVATE);
    expect(JSON.stringify({ ...localStorage }) + location.href).not.toContain(PRIVATE);
    await click("I saved it, hide the key");
    expect(document.documentElement.outerHTML).not.toContain(PRIVATE);
    expect(text()).toContain(pair.publicKey);
  });

  test("another pair asks first", async () => {
    const { api, state } = fake();
    await show(api);
    await click("Create new keys");
    expect(state.created).toBe(0);
    expect(text()).toContain("The current keys keep working");
    await click("Create new keys");
    expect(state.created).toBe(1);
    expect(text()).toContain(PRIVATE);
  });

  test("a member sees the public key and no button", async () => {
    await show(fake({ policy: { canWrite: false } }).api, false);
    expect(text()).toContain(pair.publicKey);
    expect(button("Create new keys")).toBeNull();
    expect(text()).toContain("Only owners and admins of the organization create keys");
  });

  test("the button follows who may write the hosts; the editor's own rule only when that read failed", async () => {
    const no = { hosts: async () => ({ status: 502, body: { code: "studio_unreachable" } }) };
    for (const [over, canManage, shown] of [[{}, false, true], [{ policy: { canWrite: false } }, true, false], [no, true, true], [no, false, false]] as const) {
      await show(fake(over).api, canManage);
      expect(!!button("Create new keys")).toBe(shown);
      await act(async () => root!.unmount());
      document.body.innerHTML = "";
    }
    await show(fake({ hosts: () => new Promise(() => {}) }).api);
    expect(button("Create new keys")!.disabled).toBe(true);
  });

  test("the private key's box is a labelled region, not an alert, and the copy button has the focus", async () => {
    for (const tokens of [[], [pair]]) {
      await show(fake({ tokens }).api);
      if (tokens.length) await click("Create new keys");
      await click(tokens.length ? "Create new keys" : "Create the keys");
      await act(async () => new Promise((r) => setTimeout(r, 20)));
      const box = document.querySelector("[data-testid=private-key]")!;
      expect(box.getAttribute("role")).toBe("region");
      expect(document.getElementById(box.getAttribute("aria-labelledby")!)!.textContent).toBe("Copy the private key now");
      expect(box.closest("[role=alert], [aria-live]")).toBeNull();
      expect(document.activeElement).toBe(button("Copy private key"));
      await act(async () => root!.unmount());
      document.body.innerHTML = "";
    }
  });

  test("inside an MCP host the button opens the editor", async () => {
    let opened = 0;
    await show(fake({ tokens: [], createKeys: null, openEditor: () => void opened++ }).api);
    expect(button("Create the keys")).toBeNull();
    await click("Create in deco Editor");
    expect(opened).toBe(1);
  });

  test("a lost answer says that the keys may exist", async () => {
    await show(fake({ tokens: [], createKeys: () => Promise.reject(new Error("net")) }).api);
    await click("Create the keys");
    expect(text()).toContain("We don't know if the keys were created");
  });

  test("a refusal keeps the rest of the screen", async () => {
    await show(fake({ tokens: [], createKeys: async () => ({ status: 409, body: { code: "analytics_site_unproven" } }) }).api);
    await click("Create the keys");
    expect(text()).toContain("Ownership of this site is not proven");
    expect(text()).toContain("Ask deco support to confirm that acme belongs to your organization");
    expect(text()).toContain("Allowed hosts");
  });

  test("pairs are newest first; keys with no public key are only counted", () => {
    expect(keyPairs({ tokens: [{ kid: "old", iat: 1 }, { ...pair, kid: "a", iat: 2 }, { ...pair, kid: "b", iat: 3 }, null] })).toMatchObject({ pairs: [{ kid: "b" }, { kid: "a" }], serverOnly: 1 });
    expect(keyPairs(null)).toEqual({ pairs: [], serverOnly: 0 });
  });
});

describe("the hosts", () => {
  test("add a host, from a pasted address", async () => {
    const { api, state } = fake();
    await show(api);
    await type("https://www.example.com/home");
    await click("Add");
    expect(state.saves).toEqual([{ hosts: ["acme.com", "www.example.com"], enforce: false, seen: "t1" }]);
    expect(text()).toContain("It applies in about 2.5 minutes");
  });

  test("a wrong, shared or already allowed host is not sent", async () => {
    const { api, state } = fake();
    await show(api);
    for (const [host, says] of [["10.0.0.1", "IP addresses are not accepted"], ["com.br", "Many different sites use com.br"], ["shop.acme.com", "shop.acme.com is already allowed"]] as const) {
      await type(host);
      await click("Add");
      expect(text()).toContain(says);
    }
    expect(state.saves).toEqual([]);
  });

  test("refusing the others says what it does before it is on", async () => {
    const { api, state } = fake();
    await show(api);
    const sw = document.getElementById("refuse-hosts")!;
    await act(async () => sw.click());
    expect(state.saves).toEqual([]);
    expect(text()).toContain("are not recorded, and can't be recovered later");
    expect(text()).toContain("your own previews");
    await click("Refuse other hosts");
    expect(state.saves).toEqual([{ hosts: ["acme.com"], enforce: true, seen: "t1" }]);
  });

  test("an empty list warns that everything is refused", async () => {
    await show(fake({ policy: { hosts: [] } }).api);
    await act(async () => document.getElementById("refuse-hosts")!.click());
    expect(text()).toContain("all browser data is refused");
  });

  test("with no choice yet, the first change asks for it", async () => {
    const { api, state } = fake({ policy: { hosts: [], enforce: null, updatedAt: null, source: "none" } });
    await show(api);
    await type("www.example.com");
    await click("Add");
    expect(state.saves).toEqual([]);
    await click("Record and mark them");
    expect(state.saves).toEqual([{ hosts: ["www.example.com"], enforce: false, seen: null }]);
  });

  test("removing asks while the others are refused, and not when they are recorded", async () => {
    const on = fake({ policy: { enforce: true } });
    await show(on.api);
    await click("Remove acme.com");
    expect(on.state.saves).toEqual([]);
    await click("Remove");
    expect(on.state.saves).toEqual([{ hosts: [], enforce: true, seen: "t1" }]);
    await act(async () => root!.unmount());
    const off = fake();
    await show(off.api);
    await click("Remove acme.com");
    expect(off.state.saves).toHaveLength(1);
  });

  test("removing the last host while the others are refused says that everything is refused", async () => {
    const says = "acme.com is the last host in the list. Without it, all browser data is refused.";
    await show(fake({ policy: { enforce: true } }).api);
    await click("Remove acme.com");
    expect(text()).toContain(says);
    await act(async () => root!.unmount());
    document.body.innerHTML = "";
    await show(fake({ policy: { enforce: true, hosts: ["acme.com", "example.com"] } }).api);
    await click("Remove acme.com");
    expect(text()).toContain("Remove acme.com?");
    expect(text()).not.toContain("all browser data is refused");
  });

  test("a refused host has Allow; a request with no host does not", async () => {
    const hosts = [{ host: "new.example.com", events: 1200, lastHour: null }, { host: "a.acme.com", events: 1, lastHour: null }, { host: "(none)", events: 1, lastHour: null }];
    const { api, state } = fake({ policy: { refused: { state: "ok", days: 7, hosts } } });
    await show(api);
    expect(text()).toContain("1,200 events refused");
    expect(text()).toContain("No host sent");
    expect([...document.querySelectorAll("button")].filter((b) => b.textContent === "Allow")).toHaveLength(1);
    await click("Allow new.example.com");
    expect(state.saves[0]!.hosts).toEqual(["acme.com", "new.example.com"]);
    expect(button("Allow new.example.com")).toBeNull();
  });

  test("refused hosts not available yet: the list still works", async () => {
    const { api } = fake({ policy: { refused: { state: "unavailable" } } });
    await show(api);
    expect(text()).toContain("Not available yet");
    expect(button("Remove acme.com")).not.toBeNull();
  });

  test("a member only reads", async () => {
    await show(fake({ policy: { canWrite: false } }).api, false);
    expect(document.getElementById("data-host")).toBeNull();
    expect(button("Remove acme.com")).toBeNull();
    expect((document.getElementById("refuse-hosts") as HTMLButtonElement).disabled).toBe(true);
  });

  test("a list that a colleague changed is read again", async () => {
    let reads = 0;
    await show(fake({ hosts: async () => ({ status: 200, body: { ...POLICY, hosts: reads++ ? ["acme.com", "theirs.example.com"] : ["acme.com"] } }), saveHosts: async () => ({ status: 409, body: { code: "hosts_changed" } }) }).api);
    await type("www.example.com");
    await click("Add");
    expect(text()).toContain("Someone else changed the list");
    expect(text()).toContain("theirs.example.com");
  });

  test("the hosts fail alone: the keys stay", async () => {
    await show(fake({ hosts: async () => ({ status: 503, body: { code: "key_pairs_disabled" } }) }).api);
    expect(text()).toContain("Not enabled yet");
    expect(text()).toContain(pair.publicKey);
  });
});

describe("the messages", () => {
  const CODES: Array<[number, string]> = [
    [401, "unauthenticated"], [403, "forbidden"], [403, "feature_not_in_plan"], [403, "org_blocked"], [404, "site_not_found"], [409, "analytics_site_unproven"], [503, "key_pairs_disabled"],
    [503, "analytics_site_unavailable"], [503, "hosted_delivery_unconfigured"], [429, "rate_limited"], [403, "credential_not_supported"], [502, "studio_unreachable"], [502, "keys_unknown"],
    [502, "analytics_unreachable"], [502, "analytics_refused"], [503, "not_saved"], [400, "bad_hosts"], [409, "hosts_changed"],
  ];
  test("each documented refusal has its own, in both languages", () => {
    for (const locale of ["en", "pt-BR"] as const) {
      setLocale(locale);
      const titles = CODES.map(([status, code]) => dataError({ status, body: { code } }, "acme").title);
      expect(new Set(titles).size).toBe(CODES.length);
      expect(titles).not.toContain(dataError({ status: 500, body: null }, "acme").title);
    }
    expect(dataError({ status: 409, body: { code: "analytics_site_unproven" } }, "acme")).toMatchObject({ title: "A propriedade deste site não foi comprovada", body: expect.stringContaining("suporte da deco") });
  });
  test("an unknown code goes by its status", () => {
    expect([403, 404, 429, 422, 0].map((status) => dataError({ status, body: { code: "toString" } }, "acme").text)).toEqual(["forbidden", "notFound", "tooMany", "unexpected", "unexpected"]);
  });
});
