// The precedence of the preview addresses: the editor's settings win, Studio's only fill what they lack.
import { describe, expect, test } from "bun:test";
import { effectivePreviewAddresses, previewOriginOf } from "../../src/cms/settings";
import { trustedHosts } from "../../src/cms/site-object";

const none = { previewServerUrl: null, productionUrl: null };
const studio = { previewServerUrl: "https://studio-preview.acme.com", productionUrl: "https://www.acme.com" };
const editor = { previewServerUrl: "https://editor-preview.acme.com", productionUrl: null };
const origin = (e: Parameters<typeof effectivePreviewAddresses>[0], s: Parameters<typeof effectivePreviewAddresses>[1]) =>
  previewOriginOf(effectivePreviewAddresses(e, s));
const hosts = (e: Parameters<typeof effectivePreviewAddresses>[0], s: Parameters<typeof effectivePreviewAddresses>[1]) =>
  trustedHosts(effectivePreviewAddresses(e, s), [], []);

describe("effectivePreviewAddresses", () => {
  test("only the editor", () => {
    expect(origin(editor, null)).toBe("https://editor-preview.acme.com");
    expect(hosts(editor, none)).toEqual(["editor-preview.acme.com"]);
  });
  test("only Studio: the fallback", () => {
    expect(origin(none, studio)).toBe("https://studio-preview.acme.com");
    expect(hosts(none, studio)).toEqual(["studio-preview.acme.com", "www.acme.com"]);
  });
  test("both: the editor wins, key by key", () => {
    expect(origin(editor, studio)).toBe("https://editor-preview.acme.com");
    // production is unset in the editor, so Studio's fills it
    expect(hosts(editor, studio)).toEqual(["editor-preview.acme.com", "www.acme.com"]);
    expect(effectivePreviewAddresses({ ...editor, productionUrl: "https://prod.acme.com" }, studio).productionUrl).toBe("https://prod.acme.com/");
  });
  test("neither", () => {
    expect(origin(none, none)).toBeNull();
    expect(origin(null, null)).toBeNull();
    expect(hosts(none, null)).toEqual([]);
  });
  test("a site without a Studio project (no seed): the editor's settings alone", () => {
    expect(origin(editor, null)).toBe("https://editor-preview.acme.com");
    expect(origin(none, undefined)).toBeNull();
  });
  test("an empty, whitespace or unusable editor value falls back to Studio", () => {
    for (const blank of ["", "   ", "\n", "ftp://x.acme.com", "not a url"]) {
      const e = { previewServerUrl: blank, productionUrl: blank };
      expect(effectivePreviewAddresses(e, studio)).toEqual({ previewServerUrl: "https://studio-preview.acme.com/", productionUrl: "https://www.acme.com/" });
      expect(effectivePreviewAddresses(e, null)).toEqual(none);
    }
  });
  test("it does not mutate its inputs", () => {
    const s = { ...studio };
    effectivePreviewAddresses(editor, s);
    expect(s).toEqual(studio);
  });
});
