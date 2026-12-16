// The interface's two languages: the same keys in both dictionaries, the language each host asks for, plurals, dates
// and numbers, and the screen that changes with it.
import { afterEach, describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { editorEn } from "../web/i18n/en";
import { followHostLocale, getLocale, localeOf, setLocale } from "../web/i18n/locale-store";
import { editorPtBr } from "../web/i18n/pt-br";
import { en } from "../web/studio/i18n/en/index.ts";
import { ptBr } from "../web/studio/i18n/pt-br/index.ts";
import { decimal, localeTag, tr, trn } from "../web/studio/i18n/use-t.ts";
import { SECTIONS } from "../web/editor";
import { weekdays } from "../web/editor/campaign-calendar";
import { autoNote, type PublishChange } from "../web/editor/publish-dialog";
import { pillView } from "../web/editor/draft-pill";

afterEach(() => setLocale("en"));

const placeholders = (s: string) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort();

describe("the dictionaries", () => {
  for (const [name, a, b] of [["the editor's texts", editorEn, editorPtBr], ["all the texts, Studio's forms too", en, ptBr]] as Array<[string, Record<string, string>, Record<string, string>]>) {
    test(`${name}: the same keys in both`, () => expect(Object.keys(b).sort()).toEqual(Object.keys(a).sort()));
    test(`${name}: no empty text`, () => expect(Object.keys(a).filter((k) => !b[k]?.trim())).toEqual([]));
  }
  test("the editor's texts give the same values in both", () => {
    const own: Record<string, string> = editorPtBr;
    expect(Object.entries(editorEn).filter(([k, v]) => placeholders(v).join() !== placeholders(own[k]!).join())).toEqual([]);
  });
  test("a plural has its two texts", () => {
    const keys = new Set(Object.keys(editorEn));
    const alone = [...keys].filter((k) => /\.(one|other)$/.test(k) && !keys.has(k.endsWith(".one") ? k.replace(/one$/, "other") : k.replace(/other$/, "one")));
    expect(alone).toEqual([]);
  });
});

describe("the language", () => {
  test("any Portuguese is pt-BR, the rest English, nothing is no answer", () => {
    expect(["pt-BR", "pt-br", "pt", "pt_PT", "en-US", "es"].map(localeOf)).toEqual(["pt-BR", "pt-BR", "pt-BR", "pt-BR", "en", "en"]);
    expect([undefined, null, "", 3].map(localeOf)).toEqual([null, null, null, null]);
  });
  test("follows the host, and keeps the language when a change of context has none", () => {
    followHostLocale({ locale: "pt-br" });
    expect(getLocale()).toBe("pt-BR");
    followHostLocale({});
    followHostLocale(undefined);
    expect(getLocale()).toBe("pt-BR");
    followHostLocale({ locale: "en-US" });
    expect(getLocale()).toBe("en");
  });
});

// A text made when the module loads would stay in the language of that moment.
test("no text is made outside a function", () => {
  const root = new URL("../web/", import.meta.url).pathname;
  const found: string[] = [];
  for (const file of new Glob("**/*.{ts,tsx}").scanSync(root)) {
    const src = ts.createSourceFile(file, readFileSync(root + file, "utf8"), ts.ScriptTarget.Latest, true);
    const visit = (n: ts.Node) => {
      if (ts.isFunctionLike(n)) return;
      if (ts.isCallExpression(n) && /^(tr|trn|translate|localeTag|decimal)$/.test(n.expression.getText())) found.push(`${file}: ${n.getText()}`);
      ts.forEachChild(n, visit);
    };
    visit(src);
  }
  expect(found).toEqual([]);
}, 60_000);

describe("in pt-BR", () => {
  test("texts, plurals, dates and numbers", () => {
    setLocale("pt-BR");
    expect(tr("common.publish")).toBe("Publicar");
    expect([0, 1, 2].map((n) => trn("draftPill.reviewChanges", n))).toEqual(["Revisar 0 alterações", "Revisar 1 alteração", "Revisar 2 alterações"]);
    expect(decimal(1234.5, 1)).toBe("1234,5");
    expect(localeTag()).toBe("pt-BR");
    expect(weekdays()[1]).toStartWith("seg");
  });
  test("labels made once in a module follow the language", () => {
    const label = () => SECTIONS.find((s) => s.id === "content")!.label;
    expect(label()).toBe("Content");
    setLocale("pt-BR");
    expect(label()).toBe("Conteúdo");
  });
  test("the note written for a release", () => {
    setLocale("pt-BR");
    const page = (label: string, status: PublishChange["status"]) => ({ name: label, label, status, kind: "page", pagePath: "/x" }) as unknown as PublishChange;
    expect(autoNote({ pages: [page("Início", "edited"), page("Promo", "new")], blocks: [page("Rodapé", "edited")] })).toBe("Atualizou Início, adicionou a página Promo e alterou Rodapé");
  });
  test("the draft button", () => {
    setLocale("pt-BR");
    expect(pillView({ status: "ready", label: "Draft 1", count: 1, saving: false } as Parameters<typeof pillView>[0])).toMatchObject({ text: "Revisar 1 alteração", tipDetail: "1 alteração não publicada · salvo" });
  });
});
