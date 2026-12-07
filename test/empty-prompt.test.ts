import { describe, expect, test } from "bun:test";
import { agentPrompt, DOCS } from "../web/editor/empty";

describe("agentPrompt", () => {
  test("names the site, lists the docs and stays short", () => {
    const p = agentPrompt({ task: "Set up monitoring for {site}", docs: [DOCS.telemetry, DOCS.analytics], org: "acme", site: "acme-store" });
    expect(p).toContain('Set up monitoring for the site "acme-store" (org "acme").');
    expect(p).toContain(`- ${DOCS.telemetry}`);
    expect(p).toContain(`- ${DOCS.analytics}`);
    expect(p).toContain("stop and point me");
    expect(p.split("\n").length).toBeLessThanOrEqual(6);
  });
  test("works without a site", () => {
    expect(agentPrompt({ task: "Set up hosting for {site}", docs: [DOCS.hosting] })).toContain("for this site.");
  });
  test("every docs URL is on docs.decocms.com", () => {
    for (const u of Object.values(DOCS)) expect(u).toStartWith("https://docs.decocms.com/");
  });
});
