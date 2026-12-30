// Hosting on a phone (web/editor/phone-hosting.tsx): rows that open in the drawer of the bar, forms in the drawer, and a
// question before what changes the live site or deletes. The transport is made up: nothing real is called.
import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot, useDom, skip } from "./dom";
import { buttonNamed, click, FakeCms, longMeta, tick } from "./editor-harness";
import { SECTIONS } from "../web/editor";
import { FocusFrame, FocusProvider } from "../web/editor/focus";
import { HostingView, type HostingTransport } from "../web/editor/hosting";
import { EditorProvider } from "../web/editor/store";
import { SETTLE_MS } from "../web/editor/ui/settled";

useDom();
let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const dns = [{ type: "CNAME", name: "www", value: "shop.edge.example.net" }];
type Var = { name: string; value: string; scope: string };
interface World {
  canWrite: boolean;
  domains: Array<Record<string, unknown>>;
  vars: Var[];
  /** Answers a write with this instead of doing it. */
  refuse?: { status: number; body: unknown };
  /** The next reads of the variables answer this, with a 200. */
  env?: { body: unknown };
  history?: Array<Record<string, unknown>>;
  /** These reads fail. */
  broken?: string[];
  logs?: unknown;
  deployments: Array<Record<string, unknown>>;
  writes: string[];
  /** A write waits for it. */
  gate?: Promise<void>;
}
const world = (more: Partial<World> = {}): World => ({
  canWrite: true,
  domains: [{ host: "shop.example.com", canonical: true, status: "active", dns }, { host: "www.example.com", status: "pending", dns }],
  vars: [{ name: "API_URL", value: "https://api.example.com", scope: "runtime" }, { name: "API_URL", value: "other", scope: "build" }],
  deployments: [
    { id: "d1", commitSha: "abcdef1234", up: true, production: true, servingUrl: "https://shop.example.com", durationMs: 61000 },
    { id: "d2", env: "preview", commitSha: "bbcdef1234", up: true, servingUrl: "https://preview.example.com" },
  ],
  writes: [],
  ...more,
});
async function show(w: World = world(), phone = true) {
  const call: HostingTransport = async (method, path, body) => {
    if (method !== "GET") {
      w.writes.push(`${method} ${path}${body ? ` ${JSON.stringify(body)}` : ""}`);
      await w.gate;
      if (w.refuse) return w.refuse;
      if (path === "domains") w.domains = [...w.domains, { host: (body as { host: string }).host, status: "pending", dns }];
      else if (method === "DELETE") w.domains = w.domains.filter((d) => `domains/${d.host}` !== path);
      else if (path === "env") w.vars = (body as { vars: Var[] }).vars;
      return { status: 200, body: {} };
    }
    if (w.broken?.includes(path)) return { status: 502, body: { error: `no ${path}` } };
    const answers: Record<string, unknown> = { access: { canWrite: w.canWrite }, domains: { items: w.domains }, deployments: { items: w.deployments }, env: w.env ? w.env.body : { vars: w.vars }, "deployments/history": { items: w.history ?? [] }, "deployments/logs": w.logs ?? { available: false } };
    return { status: 200, body: answers[path] ?? {} };
  };
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root!.render(
      <EditorProvider org="acme" site="shop" client={new FakeCms({}, longMeta(1)).client()} person="ana@example.com" canWrite>
        <FocusProvider on={phone}>
          <FocusFrame sections={SECTIONS} section="hosting" onSection={() => {}} site={{ title: "Acme store", org: "Acme" }}>
            <HostingView call={call} />
          </FocusFrame>
        </FocusProvider>
      </EditorProvider>,
    ),
  );
  for (let i = 0; i < 6; i++) await tick();
  return w;
}
const front = () => document.querySelector<HTMLElement>("[data-pill] [data-front]");
const inFront = (name: string) => [...front()!.querySelectorAll<HTMLButtonElement>("button,a")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name);
const row = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("section button")].find((b) => b.textContent!.startsWith(text))!;
const settle = () => skip(SETTLE_MS + 20);
const open = async (text: string) => {
  await click(row(text));
  await settle();
};
/** Presses an action of the drawer and says yes to its question. */
const yes = async (name: string) => {
  await click(inFront(name)!);
  await settle();
  await click(inFront(name)!);
  for (let i = 0; i < 6; i++) await tick();
};
const type = async (label: string, value: string) => {
  const input = [...front()!.querySelectorAll("label")].find((l) => l.firstChild!.textContent === label)!.querySelector<HTMLInputElement | HTMLTextAreaElement>("input,textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(input.tagName === "INPUT" ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("a domain", () => {
  test("opens in the drawer with its records, and Close gives the focus back", async () => {
    await show();
    await open("www.example.com");
    expect(front()!.getAttribute("aria-label")).toBe("www.example.com");
    expect((inFront("Open") as unknown as HTMLAnchorElement).href).toBe("https://www.example.com/");
    expect(inFront("Copy CNAME · Value: shop.edge.example.net")).toBeDefined();
    await click(inFront("Close")!);
    await tick(20);
    expect([front(), document.activeElement === row("www.example.com")]).toEqual([null, true]);
  });
  test("Remove names the domain, a no changes nothing, and a yes removes only it, once", async () => {
    const w = await show();
    await open("shop.example.com");
    await click(inFront("Remove")!);
    await settle();
    expect(front()!.textContent).toContain("Remove shop.example.com?");
    expect(front()!.textContent).toContain("canonical domain");
    await click(inFront("Cancel")!);
    await settle();
    expect(w.writes).toEqual([]);
    await click(inFront("Remove")!);
    await settle();
    const button = inFront("Remove")!;
    await click(button);
    await click(button);
    for (let i = 0; i < 6; i++) await tick();
    await tick(80);
    expect(w.writes).toEqual(["DELETE domains/shop.example.com"]);
    expect([front(), row("shop.example.com")]).toEqual([null, undefined] as never);
    expect(document.querySelector("header [role=status]")!.textContent).toBe("shop.example.com removed.");
    expect(document.activeElement?.tagName).toBe("H1");
  });
  test("a refusal stays in the drawer, with the domain", async () => {
    await show(world({ refuse: { status: 502, body: { error: "no answer" } } }));
    await open("www.example.com");
    await yes("Remove");
    expect(front()!.getAttribute("aria-label")).toBe("www.example.com");
    expect(front()!.querySelector("[role=alert]")!.textContent).toBe("no answer");
    expect(inFront("Remove")!.disabled).toBe(false);
  });
  test("a refusal that comes after the drawer closed is said at the top of the page, not in another drawer", async () => {
    let let_go = () => {};
    const w = await show(world({ refuse: { status: 502, body: { error: "no answer" } }, gate: new Promise((r) => (let_go = r)) }));
    await open("www.example.com");
    await yes("Remove");
    expect(front()!.textContent).toContain("Removing…");
    await click(inFront("Close")!);
    await open("shop.example.com");
    expect(inFront("Remove")!.disabled).toBe(true);
    expect(front()!.textContent).not.toContain("Removing…");
    await act(async () => let_go());
    await tick();
    expect(front()!.querySelector("[role=alert]")).toBeNull();
    expect(document.querySelector("header [role=status]")!.textContent).toBe("no answer");
    expect(w.writes.length).toBe(1);
  });
  test("Add checks the name first, then shows the records of the new domain", async () => {
    const w = await show();
    await settle();
    await click([...document.querySelectorAll("[data-pill] button")].find((b) => b.getAttribute("aria-label") === "Add domain")!);
    await settle();
    expect(document.activeElement).toBe(front()!.querySelector("input"));
    await type("Domain", "nope");
    await click(inFront("Add domain")!);
    expect(front()!.querySelector("[role=alert]")!.textContent).toContain("TLD");
    expect(front()!.querySelector("input")!.getAttribute("aria-invalid")).toBe("true");
    expect(w.writes).toEqual([]);
    await type("Domain", "New.Example.com");
    await click(inFront("Add domain")!);
    for (let i = 0; i < 6; i++) await tick();
    expect(w.writes).toEqual(['PUT domains {"host":"new.example.com"}']);
    expect(front()!.getAttribute("aria-label")).toBe("new.example.com");
    expect(front()!.textContent).toContain("DNS records");
  });
});

describe("a deployment", () => {
  test("Redeploy asks, and only the live one has it", async () => {
    const w = await show();
    await open("bbcdef1");
    expect([inFront("Open"), inFront("Redeploy")].map(Boolean)).toEqual([true, false]);
    await click(inFront("Close")!);
    await open("abcdef1");
    await click(inFront("Redeploy")!);
    await settle();
    expect(front()!.textContent).toContain("The newest production code (abcdef1) is published again");
    expect(w.writes).toEqual([]);
    await click(inFront("Redeploy")!);
    for (let i = 0; i < 6; i++) await tick();
    expect(w.writes).toEqual(['POST deploy {"mode":"current"}']);
    expect(document.querySelector("header [role=status]")!.textContent).toBe("Redeploy started.");
  });
  test("Redeploy names the code it publishes, not the one that is live, and says how its last build went", async () => {
    const w = await show(world({ history: [{ id: "h1", type: "build", outcome: "failure", commitSha: "fff0000aaa", createdAt: "2026-12-30T10:00:00Z" }, { id: "h0", type: "build", outcome: "success", commitSha: "abcdef1234", createdAt: "2026-12-29T10:00:00Z" }] }));
    await open("abcdef1");
    await click(inFront("Redeploy")!);
    await settle();
    expect(front()!.textContent).toContain("The newest production code (fff0000) is published again, with the saved variables. The last build failed. Live now: abcdef1.");
    expect(w.writes).toEqual([]);
  });
  test("a preview that is up never has it; without a production deployment, Deploy is a row", async () => {
    await show(world({ deployments: [{ id: "d2", env: "preview", commitSha: "bbcdef1234", up: true }] }));
    await open("bbcdef1");
    expect(inFront("Redeploy")).toBeUndefined();
    await click(inFront("Close")!);
    expect(row("Deploy")).toBeDefined();
  });
  test("its logs are a page of the drawer, with a way back and a retry", async () => {
    const w = await show(world({ broken: ["deployments/logs"], logs: { text: "built", url: "https://example.com/log" } }));
    await open("abcdef1");
    await click(inFront("Build logs")!);
    await tick();
    expect(front()!.textContent).toContain("no deployments/logs");
    w.broken = [];
    await click(inFront("Retry")!);
    await tick();
    expect(front()!.querySelector("pre")!.textContent).toBe("built");
    await click(inFront("Back to Back") ?? front()!.querySelector("button")!);
    await tick();
    expect(front()!.getAttribute("aria-label")).toBe("abcdef1");
  });
  test("the Deploy of a site with nothing hosted asks too", async () => {
    const w = await show(world({ domains: [], vars: [], deployments: [] }));
    await click(buttonNamed("Deploy"));
    await settle();
    expect(front()!.textContent).toContain("Deploy the site?");
    expect(w.writes).toEqual([]);
  });
});

describe("a variable", () => {
  test("its value is hidden until it is asked for", async () => {
    await show();
    await open("API_URL");
    expect(front()!.textContent).not.toContain("https://api.example.com");
    await click(inFront("Show value")!);
    expect(front()!.textContent).toContain("https://api.example.com");
  });
  test("Delete takes away only the one of its scope, and keeps what a colleague added meanwhile", async () => {
    const w = await show();
    await open("API_URL");
    w.vars = [...w.vars, { name: "THEIRS", value: "1", scope: "runtime" }];
    await yes("Delete");
    expect(w.vars).toEqual([{ name: "API_URL", value: "other", scope: "build" }, { name: "THEIRS", value: "1", scope: "runtime" }]);
  });
  test("when the list cannot be read again, nothing is written", async () => {
    const w = await show();
    await open("API_URL");
    w.broken = ["env"];
    await yes("Delete");
    expect(w.writes).toEqual([]);
    expect(front()!.querySelector("[role=alert]")!.textContent).toBe("no env");
  });
  test("what went wrong with a form goes with it", async () => {
    await show(world({ refuse: { status: 502, body: { error: "no answer" } } }));
    await open("API_URL");
    await click(inFront("Edit")!);
    await settle();
    await type("Value", "mine");
    await click(inFront("Save")!);
    for (let i = 0; i < 6; i++) await tick();
    expect(front()!.textContent).toContain("no answer");
    await click(front()!.querySelector("button")!);
    await settle();
    await click(inFront("Discard")!);
    await settle();
    expect(front()!.getAttribute("aria-label")).toBe("API_URL");
    expect(front()!.querySelector("[role=alert]")).toBeNull();
  });
  test.each([["no list", {}], ["null", null], ["a null list", { vars: null }], ["a value that is null", { vars: [{ name: "A", value: null }] }]])("an answer with %s is not a list: nothing is written", async (_, body) => {
    const w = await show();
    await open("API_URL");
    w.env = { body };
    await yes("Delete");
    expect(w.writes).toEqual([]);
    expect(front()!.querySelector("[role=alert]")!.textContent).toBe("The list of variables could not be read. Nothing was changed.");
  });
  test("Delete says that it may apply at once, and asks again when a colleague changed the value", async () => {
    const w = await show();
    await open("API_URL");
    w.vars = [{ ...w.vars[0]!, value: "theirs" }, w.vars[1]!];
    await click(inFront("Delete")!);
    await settle();
    expect(front()!.textContent).toContain("It may apply at once or only on the next deploy");
    await click(inFront("Delete")!);
    await settle();
    expect(w.writes).toEqual([]);
    expect(front()!.textContent).toContain("API_URL has changed");
    await click(inFront("Delete")!);
    for (let i = 0; i < 6; i++) await tick();
    expect(w.vars.map((v) => v.value)).toEqual(["other"]);
  });
  const edit = async (value: string) => {
    await open("API_URL");
    await click(inFront("Edit")!);
    await settle();
    await type("Value", value);
  };
  test("an edit over a value that a colleague changed shows theirs and asks; a no keeps the form, a yes saves", async () => {
    const w = await show();
    await edit("mine");
    w.vars = [{ ...w.vars[0]!, value: "theirs" }, w.vars[1]!];
    await click(inFront("Save")!);
    await settle();
    expect([w.writes, front()!.textContent!.includes("theirs")]).toEqual([[], true]);
    await click(inFront("Cancel")!);
    await settle();
    expect(front()!.querySelector("textarea")!.value).toBe("mine");
    expect(document.activeElement === front()!.querySelector("textarea")).toBe(true);
    await click(inFront("Save")!);
    await settle();
    let saved!: () => void;
    w.gate = new Promise((done) => (saved = done));
    await click(inFront("Save mine")!);
    await settle();
    // While it saves, the field takes nothing: it would be lost.
    const field = front()!.querySelector("textarea")!;
    expect([field.readOnly, document.activeElement === field]).toEqual([true, false]);
    saved();
    for (let i = 0; i < 6; i++) await tick();
    expect(w.vars.map((v) => v.value)).toEqual(["mine", "other"]);
  });
  test("an edit of a variable that a colleague deleted asks before it adds it again", async () => {
    const w = await show();
    await edit("mine");
    w.vars = [w.vars[1]!];
    await click(inFront("Save")!);
    await settle();
    expect([w.writes, front()!.textContent!.includes("API_URL was deleted")]).toEqual([[], true]);
    await click(inFront("Add it again")!);
    for (let i = 0; i < 6; i++) await tick();
    expect(w.vars).toEqual([{ name: "API_URL", value: "other", scope: "build" }, { name: "API_URL", value: "mine", scope: "runtime" }]);
  });
  test("a form with a text asks before it closes or goes back; one without does not", async () => {
    await show();
    await edit("mine");
    for (const leave of ["Close", "Back to API_URL"].filter((n) => inFront(n))) {
      await act(async () => front()!.querySelector("textarea")!.focus());
      await click(inFront(leave)!);
      await settle();
      expect(front()!.textContent).toContain("Discard what you typed?");
      await click(inFront("Cancel")!);
      await settle();
      expect(front()!.querySelector("textarea")!.value).toBe("mine");
      // The field has the focus again, not the button that asked.
      expect(document.activeElement === front()!.querySelector("textarea")).toBe(true);
    }
    await act(async () => void front()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    await settle();
    expect(front()!.textContent).toContain("Discard what you typed?");
    await click(inFront("Discard")!);
    await settle();
    expect(front()?.querySelector("textarea") ?? null).toBeNull();
    if (front()) await click(inFront("Close")!);
    await open("Add variable");
    await click(inFront("Close")!);
    await tick();
    expect(front()).toBeNull();
  });
  test("a value of many lines keeps them; Enter sends the form only while there is one line", async () => {
    const w = await show(world({ vars: [{ name: "KEY", value: "one\ntwo", scope: "runtime" }] }));
    await open("KEY");
    await click(inFront("Edit")!);
    await settle();
    const field = front()!.querySelector("textarea")!;
    const enter = () => act(async () => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
    expect([field.value, Number(field.rows)]).toEqual(["one\ntwo", 2]);
    await type("Value", "one\ntwo\nthree");
    await enter();
    expect(w.writes).toEqual([]);
    await click(inFront("Save")!);
    for (let i = 0; i < 6; i++) await tick();
    expect(w.vars[0]!.value).toBe("one\ntwo\nthree");
  });
  test("Edit saves the new value; the name and the scope stay", async () => {
    const w = await show();
    await open("API_URL");
    await click(inFront("Edit")!);
    await settle();
    await type("Value", "https://two.example.com");
    await click(inFront("Save")!);
    for (let i = 0; i < 6; i++) await tick();
    expect(w.vars.map((v) => [v.name, v.value, v.scope])).toEqual([["API_URL", "https://two.example.com", "runtime"], ["API_URL", "other", "build"]]);
    expect(front()).toBeNull();
  });
  test("Add refuses a name that is there, and saves one for the build", async () => {
    const w = await show();
    await open("Add variable");
    await type("Name", "API_URL");
    await click(inFront("Save")!);
    expect(front()!.querySelector("[role=alert]")!.textContent).toContain("already exists");
    await type("Name", "TOKEN_URL");
    await type("Value", "x");
    await click(inFront("Build time")!);
    await click(inFront("Save")!);
    for (let i = 0; i < 6; i++) await tick();
    expect(w.vars.at(-1)).toEqual({ name: "TOKEN_URL", value: "x", scope: "build" });
  });
});

test("who may only read sees everything and can change nothing", async () => {
  await show(world({ canWrite: false }));
  expect(row("Add variable")).toBeUndefined();
  await open("www.example.com");
  expect([inFront("Open"), inFront("Remove")].map(Boolean)).toEqual([true, false]);
  await click(inFront("Close")!);
  await open("abcdef1");
  expect(inFront("Redeploy")).toBeUndefined();
  await click(inFront("Close")!);
  await open("API_URL");
  expect([inFront("Show value"), inFront("Edit"), inFront("Delete")].map(Boolean)).toEqual([true, false, false]);
});
test("a part that failed has its own Retry, and no variable can be added to a list that was not read", async () => {
  const w = await show(world({ broken: ["env"] }));
  expect(document.body.textContent).toContain("no env");
  expect(row("Add variable")).toBeUndefined();
  w.broken = [];
  await click(row("Retry"));
  for (let i = 0; i < 6; i++) await tick();
  expect(row("Add variable")).toBeDefined();
});
test("the second tap of a double tap on a row does nothing in the drawer", async () => {
  await show();
  await click(row("www.example.com"));
  await tick();
  await click(inFront("Remove")!);
  await tick();
  expect(front()!.getAttribute("aria-label")).toBe("www.example.com");
});
test("the second tap of a yes presses nothing: not the drawer behind the question, and not the row under it", async () => {
  const tap = (el: Element) =>
    act(async () => {
      el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    });
  let letGo = () => {};
  await show(world({ gate: new Promise((r) => (letGo = r)) }));
  await open("abcdef1");
  await click(inFront("Redeploy")!);
  await settle();
  await tap(inFront("Redeploy")!);
  await tick();
  await tap(inFront("Build logs")!);
  expect(front()!.getAttribute("aria-label")).toBe("abcdef1");
  await act(async () => letGo());
  for (let i = 0; i < 6; i++) await tick();
  await tap(row("www.example.com"));
  expect(!!front()).toBe(false);
  await settle();
  await tap(row("www.example.com"));
  expect(!!front()).toBe(true);
});
test("three quick Enters in the form of a wide screen save once", async () => {
  const w = await show(world({ gate: new Promise(() => {}) }), false);
  await click(buttonNamed("Add domain")!);
  await tick();
  const field = document.querySelector<HTMLInputElement>("#hosting-domain")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "new.example.com");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => void [1, 2, 3].forEach(() => field.form!.requestSubmit()));
  expect(w.writes).toEqual(['PUT domains {"host":"new.example.com"}']);
});
test("a wide screen keeps its menus", async () => {
  await show(world(), false);
  expect(buttonNamed("Actions for www.example.com")).not.toBeNull();
  expect(document.querySelector("[data-pill]")).toBeNull();
});

describe("a wide screen has the same questions", () => {
  const wide = async (w: World) => (await show(w, false), w);
  const menu = async (label: string, item: string) => {
    const trigger = buttonNamed(label) as HTMLElement;
    await act(async () => void trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
    await tick(20);
    const found = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent === item);
    if (found) await click(found);
    else await act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    await settle();
    return !!found;
  };
  const question = () => document.querySelector<HTMLElement>("[role=alertdialog]");
  const press = async (name: string, within = question()) => {
    await click([...within!.querySelectorAll("button")].find((b) => b.textContent === name)!);
    for (let i = 0; i < 6; i++) await tick();
    await settle();
  };
  const dialog = () => document.querySelector<HTMLElement>("[role=dialog]");
  const edit = async (value: string) => {
    await menu("Actions for API_URL", "Edit");
    const field = dialog()!.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const one = (more: Partial<World> = {}) => world({ vars: [{ name: "API_URL", value: "old", scope: "runtime" }], ...more });

  test("Redeploy asks, names the code, and a preview does not have it", async () => {
    const w = await wide(world());
    expect(await menu("Actions for deployment bbcdef1", "Redeploy")).toBe(false);
    await menu("Actions for deployment abcdef1", "Redeploy");
    expect([question()!.textContent!.includes("The newest production code (abcdef1) is published again"), w.writes]).toEqual([true, []]);
    await press("Cancel");
    expect(document.activeElement).toBe(buttonNamed("Actions for deployment abcdef1"));
    await menu("Actions for deployment abcdef1", "Redeploy");
    await press("Redeploy");
    expect(w.writes).toEqual(['POST deploy {"mode":"current"}']);
  });
  test("with previews only, Deploy asks", async () => {
    const w = await wide(world({ deployments: [{ id: "d2", env: "preview", commitSha: "bbcdef1234", up: true }] }));
    await click(buttonNamed("Deploy")!);
    await settle();
    expect(question()!.textContent).toContain("Deploy the site?");
    expect(w.writes).toEqual([]);
    await press("Cancel");
    expect(document.activeElement === buttonNamed("Deploy")).toBe(true);
  });
  test("an edit keeps what a colleague added meanwhile", async () => {
    const w = await wide(one());
    await edit("mine");
    w.vars = [...w.vars, { name: "THEIRS", value: "1", scope: "runtime" }];
    await press("Save", dialog());
    expect([w.vars.map((v) => v.value), !!dialog()]).toEqual([["mine", "1"], false]);
  });
  test("an edit over a value that a colleague changed asks; a no keeps the form, a yes saves", async () => {
    const w = await wide(one());
    await edit("mine");
    w.vars = [{ name: "API_URL", value: "theirs", scope: "runtime" }];
    await press("Save", dialog());
    expect([w.writes, question()!.textContent!.includes("theirs")]).toEqual([[], true]);
    await press("Cancel");
    expect(dialog()!.querySelector("textarea")!.value).toBe("mine");
    expect(document.activeElement).toBe(dialog()!.querySelector("textarea"));
    await press("Save", dialog());
    let saved!: () => void;
    w.gate = new Promise((done) => (saved = done));
    await press("Save mine");
    const field = dialog()!.querySelector("textarea")!;
    expect([field.readOnly, document.activeElement === field]).toEqual([true, false]);
    saved();
    for (let i = 0; i < 6; i++) await tick();
    expect([w.vars.map((v) => v.value), !!dialog()]).toEqual([["mine"], false]);
  });
  test("a form with a text asks before Escape or Cancel closes it; one without does not", async () => {
    const w = await wide(one());
    const escape = async () => {
      await act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
      await settle();
    };
    await menu("Actions for API_URL", "Edit");
    await escape();
    expect([!!dialog(), !!question()]).toEqual([false, false]);
    await tick(60);
    expect(document.activeElement === buttonNamed("Actions for API_URL")).toBe(true);
    await edit("mine");
    await escape();
    expect(question()!.textContent).toContain("Discard what you typed?");
    await press("Cancel");
    const field = dialog()!.querySelector("textarea")!;
    expect([field.value, document.activeElement === field]).toEqual(["mine", true]);
    await press("Cancel", dialog());
    await press("Discard");
    expect([!!dialog(), !!question(), w.writes]).toEqual([false, false, []]);
    await tick(60);
    expect(document.activeElement === buttonNamed("Actions for API_URL")).toBe(true);
  });
  const typeIn = (id: string, value: string) =>
    act(async () => {
      const field = document.getElementById(id) as HTMLInputElement;
      field.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  test.each([["Add domain", "hosting-domain"], ["Add variable", "hosting-var-name"]])("%s asks too; a no goes back to the field, a yes to the button", async (button, id) => {
    await wide(one());
    await click(buttonNamed(button));
    await press("Cancel", dialog());
    expect([!!dialog(), !!question()]).toEqual([false, false]);
    await click(buttonNamed(button));
    await typeIn(id, "NEW");
    // As a click outside does.
    await act(async () => dialog()!.focus());
    await press("Cancel", dialog());
    expect(question()!.textContent).toContain("Discard what you typed?");
    await press("Cancel");
    expect([document.activeElement?.id, (document.activeElement as HTMLInputElement).value]).toEqual([id, "NEW"]);
    await press("Cancel", dialog());
    await press("Discard");
    await tick(60);
    expect([!!dialog(), document.activeElement === buttonNamed(button)]).toEqual([false, true]);
  });
  test("a list that cannot be read is said in the form, and nothing is written", async () => {
    const w = await wide(one());
    await edit("mine");
    w.env = { body: {} };
    await press("Save", dialog());
    expect([w.writes, dialog()!.textContent!.includes("could not be read")]).toEqual([[], true]);
  });
  test("Delete takes away only its own, and asks again when the value changed", async () => {
    const w = await wide(one());
    await menu("Actions for API_URL", "Delete");
    w.vars = [{ name: "API_URL", value: "theirs", scope: "runtime" }, { name: "THEIRS", value: "1", scope: "runtime" }];
    await press("Delete");
    expect([w.writes, question()!.textContent!.includes("API_URL has changed")]).toEqual([[], true]);
    await press("Delete");
    expect(w.vars.map((v) => v.name)).toEqual(["THEIRS"]);
  });
});
