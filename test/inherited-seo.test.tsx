// A page's empty SEO fields: the values they inherit from the global SEO block (shown, never saved).
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { effectiveSeoTitle, globalSeoBlock, inheritedSeo } from "../web/editor/inherited-seo";
import { BooleanField } from "../web/studio/components/sections-editor/fields/boolean-field";
import { InheritedNote, InheritedValuesContext } from "../web/studio/components/sections-editor/fields/inherited-value";
import { StringField } from "../web/studio/components/sections-editor/fields/string-field";

const global = {
  __resolveType: "site/sections/Seo/SeoDefaults.tsx",
  title: "Resort 27 | Osklen",
  titleTemplate: "Resort 27 | Osklen",
  description: "Novidades",
  image: "https://img.example.com/fav.png",
  openGraphConfig: { image: "https://img.example.com/og.png" },
  noIndexing: false,
};

describe("the global SEO block", () => {
  test("globalSEO first, then Site SEO, else none", () => {
    expect(globalSeoBlock(["Site SEO", "globalSEO", "pages-home"], {})).toBe("globalSEO");
    expect(globalSeoBlock(["Site SEO", "pages-home"], {})).toBe("Site SEO");
    expect(globalSeoBlock(["pages-home"], {})).toBeNull();
  });
  test("a page SEO without the global fallback inherits nothing", () => {
    expect(globalSeoBlock(["globalSEO"], { withoutGlobalSeo: true })).toBeNull();
  });
});

describe("what the fields inherit", () => {
  test("title and description through their templates; the share image is OpenGraph's first", () => {
    expect(inheritedSeo(global)).toEqual({ title: "Resort 27 | Osklen", description: "Novidades", image: "https://img.example.com/og.png", noIndexing: false });
    expect(inheritedSeo({ title: "Bags", titleTemplate: "%s | Osklen" }).title).toBe("Bags | Osklen");
    expect(inheritedSeo({ image: "https://img.example.com/a.png" }).image).toBe("https://img.example.com/a.png");
  });
  test("no block, or empty values: nothing", () => {
    expect(inheritedSeo(undefined)).toEqual({});
    expect(inheritedSeo({ title: "  ", description: "" })).toEqual({});
  });
  test("the SEO row's title: the page's own wins", () => {
    expect(effectiveSeoTitle({ title: "Home" }, inheritedSeo(global))).toBe("Home");
    expect(effectiveSeoTitle({}, inheritedSeo(global))).toBe("Resort 27 | Osklen");
    expect(effectiveSeoTitle(undefined, {})).toBeUndefined();
  });
});

const withInherited = (node: React.ReactNode, values: Record<string, unknown>) =>
  renderToStaticMarkup(<InheritedValuesContext.Provider value={{ values }}>{node}</InheritedValuesContext.Provider>);

describe("the fields show it", () => {
  test("an empty text field: the inherited value as placeholder, and the note", () => {
    const html = withInherited(
      <>
        <StringField schema={{ type: "string" }} value={undefined} onChange={() => {}} path="title" label="Title" />
        <InheritedNote path="title" value={undefined} />
      </>,
      { title: "Resort 27 | Osklen" },
    );
    expect(html).toContain('placeholder="Resort 27 | Osklen"');
    expect(html).toContain("Inherited from global SEO");
    expect(html).toContain('value=""');
  });
  test("a field with its own value: no placeholder, no note", () => {
    const html = withInherited(
      <>
        <StringField schema={{ type: "string" }} value="Mine" onChange={() => {}} path="title" label="Title" />
        <InheritedNote path="title" value="Mine" />
      </>,
      { title: "Resort 27 | Osklen" },
    );
    expect(html).not.toContain("placeholder=");
    expect(html).not.toContain("Inherited");
  });
  test("an unset switch shows the inherited state and says so", () => {
    const html = withInherited(
      <>
        <BooleanField schema={{ type: "boolean" }} value={undefined} onChange={() => {}} path="noIndexing" label="No index" />
        <InheritedNote path="noIndexing" value={undefined} />
      </>,
      { noIndexing: true },
    );
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain("Inherited from global SEO: on");
  });
  test("the image: a thumbnail with the note", () => {
    const html = withInherited(<InheritedNote path="image" value="" />, { image: "https://img.example.com/og.png" });
    expect(html).toContain('src="https://img.example.com/og.png"');
  });
  test("without the context nothing changes", () => {
    const html = renderToStaticMarkup(<StringField schema={{ type: "string" }} value={undefined} onChange={() => {}} path="title" label="Title" />);
    expect(html).not.toContain("placeholder=");
  });
});
