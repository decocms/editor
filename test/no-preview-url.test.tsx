// The canvas without a preview URL in the site's settings: an empty state that links to the Settings field.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { NoPreviewUrl, PREVIEW_URL_FIELD, SettingsLinkProvider, takeSettingsFocus } from "../web/editor/settings-link";

describe("NoPreviewUrl", () => {
  test("says no preview URL is set and offers Settings", () => {
    const html = renderToStaticMarkup(
      <SettingsLinkProvider onSection={() => {}}>
        <NoPreviewUrl />
      </SettingsLinkProvider>,
    );
    expect(html).toContain("No preview URL set");
    expect(html).toContain("Set your site&#x27;s preview URL to see pages here.");
    expect(html).toContain("Open Settings");
    expect(html).not.toContain("<iframe");
  });
  test("without section navigation it shows no button", () => {
    expect(renderToStaticMarkup(<NoPreviewUrl />)).not.toContain("Open Settings");
  });
});

describe("takeSettingsFocus", () => {
  test("reads the field from the address hash", () => {
    expect(takeSettingsFocus(`#${PREVIEW_URL_FIELD}`)).toBe(PREVIEW_URL_FIELD);
    expect(takeSettingsFocus("")).toBeNull();
    expect(takeSettingsFocus("#")).toBeNull();
  });
  test("a broken escape in the hash names no field, and does not throw", () => {
    for (const bad of ["#%", "#%E0%A4%A", "#100%"]) expect(takeSettingsFocus(bad)).toBe(bad.slice(1));
  });
});
