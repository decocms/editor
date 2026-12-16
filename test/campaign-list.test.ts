// The Calendar's list: groups (live, scheduled, ended), their order, and the search that ignores accents.
import { describe, expect, test } from "bun:test";
import { campaignGroup, foldText, groupCampaigns } from "../web/editor/campaign-calendar";

const now = Date.parse("2027-12-10T12:00:00Z");
const at = (d: string) => `2027-12-${d}T12:00:00Z`;

describe("campaignGroup", () => {
  test("no start and no end is live", () => expect(campaignGroup({}, now)).toBe("live"));
  test("inside the window is live", () => expect(campaignGroup({ start: at("01"), end: at("20") }, now)).toBe("live"));
  test("before the start is scheduled", () => expect(campaignGroup({ start: at("15") }, now)).toBe("scheduled"));
  test("after the end is ended", () => expect(campaignGroup({ end: at("05") }, now)).toBe("ended"));
  test("an end before its start is ended", () => expect(campaignGroup({ start: at("20"), end: at("15") }, now)).toBe("ended"));
});

describe("groupCampaigns", () => {
  const values = {
    "Black Friday": { start: at("01"), end: at("12") },
    Natal: { start: at("05"), end: at("25") },
    Sempre: {},
    "Liquidação Verão": { start: at("20"), end: at("30") },
    Réveillon: { start: at("15"), end: at("31") },
    Halloween: { start: at("01"), end: at("02") },
    "Cyber Week": { start: at("01"), end: at("08") },
  };
  test("live first by nearest end, then scheduled by start, then ended by latest end", () => {
    expect(groupCampaigns(values, "", now)).toEqual([
      { id: "live", names: ["Black Friday", "Natal", "Sempre"] },
      { id: "scheduled", names: ["Réveillon", "Liquidação Verão"] },
      { id: "ended", names: ["Cyber Week", "Halloween"] },
    ]);
  });
  test("the search ignores case and accents and drops empty groups", () => {
    expect(groupCampaigns(values, "  LIQUIDACAO ", now)).toEqual([{ id: "scheduled", names: ["Liquidação Verão"] }]);
    expect(groupCampaigns(values, "reveillon", now)).toEqual([{ id: "scheduled", names: ["Réveillon"] }]);
    expect(groupCampaigns(values, "zzz", now)).toEqual([]);
  });
  test("foldText", () => expect(foldText("Promoção ÁGUA")).toBe("promocao agua"));
});
