// Two fields that point at other blocks. A field bound to a saved block (a loader shared by several sections) opens that
// block's body, which is an index stub until the editor loads it; before the fix the stub showed as empty fields. A list
// of sections (`Section[]`, a blog post's body) opens an item at its props; before the fix it showed a "Section" row
// that opened another one.
import { createRoot, useDom } from "./dom";
import { afterEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { FormHostProvider, type FormHost } from "../web/editor/form-host";
import { decofileWithStubs } from "../web/editor/cms";
import { resolveSchema } from "../web/studio/components/sections-editor/resolve-schema";
import { SchemaForm } from "../web/studio/components/sections-editor/schema-form";
import type { Crumb } from "../web/studio/components/sections-editor/schema-form-breadcrumb";
import { BlocksSiteEditorProvider } from "../web/studio/components/sections-editor/blocks-site-editor";

useDom();

const SECTION = "site/sections/Featured.tsx";
const LOADER = "site/loaders/Picks.ts";
const SAVED = "Home picks";
const POST = "site/loaders/Post.ts";
const PARAGRAPH = "site/sections/Paragraph.tsx";
const meta = {
  blocksMajor: 8,
  manifest: {
    blocks: {
      sections: {
        [SECTION]: { $ref: "#/definitions/Section" },
        [PARAGRAPH]: { $ref: "#/definitions/Paragraph" },
      },
      loaders: {
        [LOADER]: { $ref: "#/definitions/Loader" },
        [POST]: { $ref: "#/definitions/Post" },
      },
    },
  },
  schema: {
    definitions: {
      Resolvable: {
        title: "Select from saved",
        type: "object",
        required: ["__resolveType"],
        additionalProperties: true,
        properties: { __resolveType: { type: "string" } },
      },
      Section: {
        type: "object",
        allOf: [{ $ref: "#/definitions/Section@Props" }],
        properties: {
          __resolveType: { type: "string", enum: [SECTION], default: SECTION },
        },
      },
      "Section@Props": {
        type: "object",
        properties: {
          picks: {
            title: "Picks",
            anyOf: [
              { $ref: "#/definitions/Resolvable" },
              { $ref: "#/definitions/Loader" },
            ],
          },
        },
      },
      Paragraph: {
        title: PARAGRAPH,
        type: "object",
        allOf: [{ $ref: "#/definitions/Paragraph@Props" }],
        required: ["__resolveType"],
        properties: {
          __resolveType: {
            type: "string",
            enum: [PARAGRAPH],
            default: PARAGRAPH,
          },
        },
      },
      "Paragraph@Props": {
        type: "object",
        properties: { html: { type: "string", title: "Text" } },
      },
      __SECTION_REF__: {
        title: "Section",
        anyOf: [
          { $ref: "#/definitions/Resolvable" },
          {
            $ref: "#/definitions/Section",
            inputSchema: "#/definitions/Section@Props",
          },
          {
            $ref: "#/definitions/Paragraph",
            inputSchema: "#/definitions/Paragraph@Props",
          },
        ],
      },
      Post: {
        type: "object",
        properties: {
          __resolveType: { type: "string", enum: [POST], default: POST },
          sections: {
            type: "array",
            title: "Sections",
            items: { $ref: "#/definitions/__SECTION_REF__" },
          },
        },
      },
      Loader: {
        title: "Picks",
        type: "object",
        required: ["__resolveType"],
        properties: {
          __resolveType: { type: "string", enum: [LOADER], default: LOADER },
          slugs: { type: "array", title: "Slugs", items: { type: "string" } },
          category: { type: "string", title: "Category" },
        },
      },
    },
  },
};
const body = { __resolveType: LOADER, slugs: ["first-post"], category: "news" };

let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

test("a saved block a field points at loads before its fields show, with its values", async () => {
  const loads: string[][] = [];
  function Form() {
    const [blocks, setBlocks] = useState<Record<string, { body: unknown }>>({});
    const [crumbs, setCrumbs] = useState<Crumb[]>([]);
    const host: FormHost = {
      assetBase: null,
      readOnly: false,
      loaded: (n) => n in blocks,
      load: async (names) => {
        loads.push(names);
        setBlocks({ [SAVED]: { body } });
      },
    };
    const decofile = decofileWithStubs([SAVED], blocks, {
      entries: { [SAVED]: { version: "v1", meta: { type: LOADER } } },
    });
    return (
      <FormHostProvider value={host}>
        <SchemaForm
          schema={resolveSchema(SECTION, meta as never)!}
          value={{ __resolveType: SECTION, picks: { __resolveType: SAVED } }}
          onChange={() => {}}
          persistDefaults={false}
          basePath=""
          breadcrumbPath={crumbs}
          onBreadcrumbChange={setCrumbs}
          meta={meta as never}
          decofile={decofile}
        />
      </FormHostProvider>
    );
  }
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root!.render(
      <QueryClientProvider client={new QueryClient()}>
        <BlocksSiteEditorProvider value>
          <Form />
        </BlocksSiteEditorProvider>
      </QueryClientProvider>,
    ),
  );
  const row = [
    ...document.querySelectorAll<HTMLElement>("button,[role=button]"),
  ].find((b) => b.textContent?.includes("Picks"));
  await act(async () => row!.click());
  expect(loads).toEqual([[SAVED]]);
  expect([...document.querySelectorAll("input")].map((i) => i.value)).toContain(
    "news",
  );
  expect(document.body.textContent).toContain("first-post");
});

test("a section of a list opens at its props", async () => {
  function Form() {
    const [crumbs, setCrumbs] = useState<Crumb[]>([]);
    return (
      <SchemaForm
        schema={resolveSchema(POST, meta as never)!}
        value={{
          __resolveType: POST,
          sections: [{ __resolveType: PARAGRAPH, html: "Hello" }],
        }}
        onChange={() => {}}
        persistDefaults={false}
        basePath=""
        breadcrumbPath={crumbs}
        onBreadcrumbChange={setCrumbs}
        meta={meta as never}
        decofile={{}}
      />
    );
  }
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root!.render(
      <QueryClientProvider client={new QueryClient()}>
        <BlocksSiteEditorProvider value>
          <Form />
        </BlocksSiteEditorProvider>
      </QueryClientProvider>,
    ),
  );
  const item = document.querySelector<HTMLElement>(
    "[data-field-path='sections'] [role=button][title]",
  );
  await act(async () => item!.click());
  expect(
    document.querySelector<HTMLElement>("[data-field-path='sections.0.html']"),
  ).not.toBeNull();
});
