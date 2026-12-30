// The search of the pages: words in any order, no accents, a pasted link, and what is marked.
import { describe, expect, test } from "bun:test";
import { findPages, markedParts, plainText, searchPages } from "../web/editor/page-search";

const page = (label: string, path: string) => ({ label, path });
const pages = [page("Home", "/"), page("Como lavar lã", "/blog/como-lavar-la"), page("Botas de trilha", "/c/botas-de-trilha"), page("Botas", "/c/botas"), page("Guia: escolher botas", "/blog/escolher"), page("Produto", "/:slug/p"), page("Coleção", "/coleção")];
const labels = (x: { label: string }[]) => x.map((p) => p.label);
const marked = (text: string, ...words: string[]) => markedParts(text, words).map((p) => (p.hit ? `[${p.text}]` : p.text)).join("");

test("plainText keeps one letter for each letter", () => {
  expect(plainText("Coleção ÀÉ")).toBe("colecao ae");
  // The same text typed with separate accents.
  expect(plainText("Coleção".normalize("NFD"))).toBe("colecao");
  expect(plainText("한국 Ação")).toBe("한국 acao");
  for (const t of ["한국", "İstanbul ß", "Loja 🎄 nova", "ação"]) expect(plainText(t)).toHaveLength(t.normalize("NFC").length);
});

describe("searchPages", () => {
  test("each word is in the name or the path, with no accents or capitals", () => {
    expect(labels(searchPages(pages, "LA lavar"))).toEqual(["Como lavar lã"]);
    expect(labels(searchPages(pages, "blog botas"))).toEqual(["Guia: escolher botas"]);
    expect(searchPages(pages, "  ")).toHaveLength(pages.length);
    expect(searchPages(pages, "zebra")).toEqual([]);
    expect(labels(searchPages([page("한국", "/kr"), page("하가", "/x")], "한국"))).toEqual(["한국"]);
  });
});

describe("findPages", () => {
  test("names that start with the search go first", () => {
    expect(labels(findPages(pages, "bota").rest)).toEqual(["Botas de trilha", "Botas", "Guia: escolher botas"]);
    expect(labels(findPages(pages, "esc").rest)).toEqual(["Guia: escolher botas"]);
  });
  test("a pasted link: its page first, at that address, then the ones like it", () => {
    const hit = findPages(pages, "https://shop.example.com/c/botas?size=40");
    expect(hit.address).toBe("/c/botas?size=40");
    expect(labels(hit.at)).toEqual(["Botas"]);
    expect(labels(hit.rest)).toEqual(["Botas de trilha"]);
    expect(labels(findPages(pages, "shop.example.com/blue-boot/p").at)).toEqual(["Produto"]);
  });
  test("a pasted link with accents: its own page, not the catch-all, with the query", () => {
    const site = [...pages, page("Não achou", "/*")];
    for (const link of ["https://shop.example.com/cole%C3%A7%C3%A3o?x=1", "https://shop.example.com/coleção?x=1"]) {
      const hit = findPages(site, link);
      expect([hit.address, labels(hit.at)[0], labels(hit.rest)]).toEqual(["/cole%C3%A7%C3%A3o?x=1", "Coleção", []]);
    }
    expect(labels(findPages(site, "https://shop.example.com/50%-off").at)).toEqual(["Não achou"]);
  });
  test("the link of the home page finds only it", () => {
    const hit = findPages(pages, "https://shop.example.com/");
    expect([labels(hit.at), hit.rest]).toEqual([["Home"], []]);
  });
  test("part of a path that is typed", () => {
    expect(labels(findPages(pages, "/bot").rest)).toEqual(["Botas de trilha", "Botas"]);
    expect(labels(findPages(pages, "c/bot").rest)).toEqual(["Botas de trilha", "Botas"]);
  });
});

test("marks what was found, in the text as it is written", () => {
  expect(marked("Promoção de verão", "promocao", "ver")).toBe("[Promoção] de [ver]ão");
  expect(marked("Banana", "ana")).toBe("B[anana]");
  expect(marked("Home")).toBe("Home");
});
