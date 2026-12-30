// The page's address in parts (web/route.ts).
import { expect, test } from "bun:test";
import { pathParts } from "../web/route";

test("the parts of a path are decoded, and a broken escape stays as it is instead of throwing", () => {
  expect(pathParts("/acme/shop/editor")).toEqual(["acme", "shop", "editor"]);
  expect(pathParts("/acme/caf%C3%A9/")).toEqual(["acme", "café"]);
  expect(pathParts("/acme/shop%/editor")).toEqual(["acme", "shop%", "editor"]);
  expect(pathParts("/%E0%A4%A/%zz")).toEqual(["%E0%A4%A", "%zz"]);
  expect(pathParts("/")).toEqual([]);
});
