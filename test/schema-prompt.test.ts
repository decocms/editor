import { describe, expect, test } from "bun:test";
import { schemaPrompt } from "../web/editor/empty";

describe("schemaPrompt", () => {
  test("names the site and points to the docs", () => {
    const p = schemaPrompt("acme", "acme-store");
    expect(p).toContain('"acme-store"');
    expect(p).toContain('"acme"');
    expect(p).toContain("deco schema push");
    expect(p).toContain("https://docs.decocms.com/storefront/blocks/hosted-publishing#publishing-the-schema");
    expect(p).toContain("https://docs.decocms.com/storefront/blocks/cli");
    expect(p.split("\n").length).toBeLessThanOrEqual(6);
  });
  test("works without a site", () => {
    expect(schemaPrompt()).toContain("for this site");
  });
});
