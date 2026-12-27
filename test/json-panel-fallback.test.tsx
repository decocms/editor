// The JSON panel where Monaco can't load (`/app`, whose CSP refuses its loader script): a text area, not "Loading..."
// forever.
import { createRoot, useDom } from "./dom";
import { expect, mock, test } from "bun:test";
import { act } from "react";

useDom();

mock.module("@monaco-editor/react", () => {
  const init = () =>
    Object.assign(Promise.reject(new Event("error")), { cancel: () => {} });
  return {
    default: () => <p>Loading...</p>,
    loader: { config: () => {}, init },
  };
});
const { JsonPanel } = await import("../web/editor/json-panel");

test("a Monaco that fails to load gives a text area with the JSON", async () => {
  const root = createRoot(
    document.body.appendChild(document.createElement("div")),
  );
  await act(async () =>
    root.render(
      <JsonPanel
        value={{ title: "Hello" }}
        onSave={() => {}}
        monacoPath="/monaco/vs"
      />,
    ),
  );
  expect(document.querySelector("textarea")?.value).toContain(
    '"title": "Hello"',
  );
  await act(async () => root.unmount());
});
