/**
 * Wireframe: Studio's section outline inside a Blocks v8 site's page, loaded
 * through the page's Studio channel (see `./messages.ts`). While the Blocks
 * panel edits the page (`wireframe:activate`), it outlines the editable
 * section under the pointer, colored by kind (normal, saved, with variants),
 * and reports the hovered and the clicked one by their index in the page's
 * sections array. A click on a link to another page is reported
 * (`wireframe:link`) and not followed, so the editor opens that page in the
 * panel and the preview together: only the navigation's default action is
 * cancelled, never propagation, so in-page controls keep working. With the
 * panel closed (`wireframe:deactivate`) links are still reported, and the rest
 * of the page behaves as usual.
 *
 * The page's runtime renders framework sections (SEO, Theme, Analytics)
 * around and between the editable ones; Studio sends the keys each editable
 * section may render (`wireframe:sections`) and the wireframe aligns them
 * within the DOM by key (`alignSections`), so those drop out on their own.
 *
 * A section is any element carrying `data-manifest-key` with no such element
 * above it, not only a `<section>`: a site can mark the root of a section its
 * layout renders (a `<header>`, a `<footer>`) without changing its tag. Markers
 * inside a section are its own (a Lazy's inner section, a block rendering
 * another block's markup), so they never count as sections of the page.
 *
 * While active, each aligned section carries its index as
 * `data-deco-section-index` (`tagSections`), so the site's own code can find
 * "section i" when the editor edits it inside the preview (deco Editor).
 *
 * It moved here from the script Studio injected into the page
 * (`cms-editor-script.ts`, which v7 sites keep).
 */
import { landOn } from "./landing";
import { alignSections } from "../components/sandbox/preview/section-alignment";
import { defineStudioModule } from "./channel";
import {
  HTML_SWAP_EVENT,
  type HtmlSwapEventDetail,
  type WireframeIn,
  type WireframeOut,
  type WireframeSectionKind,
} from "./messages";

/** How long the section of a link stays outlined. */
const FLASH_MS = 2_000;

/** Any marked element; a page section is the outermost one (`isTopLevel`). */
const SECTION_SELECTOR = "[data-manifest-key]";

/** A Lazy wrapper's key is only the loader's: the label shows the inner section's. */
const LAZY_KEYS = [
  "website/sections/Rendering/Lazy.tsx",
  "website/sections/Rendering/SingleDeferred.tsx",
];

const COLORS: Record<
  WireframeSectionKind,
  { solid: string; bg: string; active: string }
> = {
  normal: {
    solid: "#06b6d4",
    bg: "rgba(6,182,212,0.06)",
    active: "rgba(6,182,212,0.18)",
  },
  global: {
    solid: "#c084fc",
    bg: "rgba(192,132,252,0.10)",
    active: "rgba(192,132,252,0.22)",
  },
  variant: {
    solid: "#22c55e",
    bg: "rgba(34,197,94,0.08)",
    active: "rgba(34,197,94,0.20)",
  },
};

/** The attribute that names an aligned section's index in the page's sections array (deco Editor). */
export const SECTION_INDEX_ATTR = "data-deco-section-index";

/**
 * Puts each section's index (`sections`, indexed like the page's sections
 * array; null: not in the DOM) on its element, and removes the attribute from
 * every other element under `root`. Writes only what differs.
 */
export function tagSections(
  root: ParentNode,
  sections: readonly (Element | null)[],
): void {
  const want = new Map<Element, string>();
  sections.forEach((el, i) => {
    if (el && !want.has(el)) want.set(el, String(i));
  });
  for (const el of Array.from(root.querySelectorAll(`[${SECTION_INDEX_ATTR}]`))) {
    if (!want.has(el)) el.removeAttribute(SECTION_INDEX_ATTR);
  }
  for (const [el, index] of want) {
    if (el.getAttribute(SECTION_INDEX_ATTR) !== index) {
      el.setAttribute(SECTION_INDEX_ATTR, index);
    }
  }
}

/** A saved offset older than this belongs to an earlier visit, not to the document being replaced. */
const SCROLL_MAX_AGE_MS = 10_000;
/** How often a document says it's still on screen, so an edit long after the last scroll keeps the offset. */
const SCROLL_HEARTBEAT_MS = 3_000;
/** How long an offset is held once the new content is in: hydration and lazy sections still move the page. */
const SCROLL_SETTLE_MS = 1_000;
/** What a person does to scroll the page, and how long the scrolling that follows is theirs (momentum, smooth keys). */
const USER_INPUT = ["wheel", "touchmove", "pointerdown", "keydown"] as const;
const USER_SCROLL_MS = 400;

export interface ScrollHold {
  /** More content is coming: keep holding. False once released. */
  renew(): boolean;
  /** The new content is in: let go once it settles. */
  settle(): void;
  release(): void;
}

/**
 * Keeps the window at `x`, `y` while its content is replaced; a person's own
 * scroll moves the offset held. A page's router can jump to the top as it
 * re-renders (Next.js does, even with `scroll: false`), and a page still short
 * clamps the offset. The scroll event comes before the paint, so the jump is
 * undone unseen.
 */
export function holdScroll(x: number, y: number): ScrollHold {
  let frame = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let held = true;
  let userUntil = 0;
  const onInput = () => {
    userUntil = performance.now() + USER_SCROLL_MS;
  };
  const apply = () => {
    if (scrollX === x && scrollY === y) return;
    if (performance.now() < userUntil) {
      x = scrollX;
      y = scrollY;
      return;
    }
    scrollTo({ left: x, top: y, behavior: "instant" });
  };
  // Also every frame: a page that grows back after a clamp fires no scroll event.
  const tick = () => {
    apply();
    frame = requestAnimationFrame(tick);
  };
  const release = () => {
    held = false;
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    removeEventListener("scroll", apply);
    for (const type of USER_INPUT) removeEventListener(type, onInput, true);
  };
  addEventListener("scroll", apply, { passive: true });
  for (const type of USER_INPUT) {
    addEventListener(type, onInput, { capture: true, passive: true });
  }
  tick();
  return {
    release,
    renew: () => {
      clearTimeout(timer);
      return held;
    },
    settle: () => {
      clearTimeout(timer);
      if (held) timer = setTimeout(release, SCROLL_SETTLE_MS);
    },
  };
}

/**
 * The page's scroll offset survives the loads the editor makes (a variant
 * picked navigates the frame, a save the page can't swap in reloads it): kept
 * per path in sessionStorage while the page is open, held on the next load
 * for a moment. Returns that hold, if any.
 */
export function keepScroll(): ScrollHold | null {
  const key = `__cms_preview_scroll:${location.pathname}`;
  let saved: { x?: number; y?: number; t?: number } | null = null;
  try {
    saved = JSON.parse(sessionStorage.getItem(key) ?? "null");
  } catch {
    // Storage off, or not ours: nothing to restore.
  }
  const save = () => {
    try {
      sessionStorage.setItem(
        key,
        JSON.stringify({ x: scrollX, y: scrollY, t: Date.now() }),
      );
    } catch {
      // Storage off: nothing to keep.
    }
  };
  let pending = false;
  addEventListener(
    "scroll",
    () => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        save();
      });
    },
    { passive: true },
  );
  setInterval(save, SCROLL_HEARTBEAT_MS);
  if (!saved || Date.now() - (saved.t ?? 0) > SCROLL_MAX_AGE_MS) return null;
  const { x = 0, y = 0 } = saved;
  if (!x && !y) return null;
  const hold = holdScroll(x, y);
  hold.settle();
  return hold;
}

/** A link that leaves the page (not a fragment, not `javascript:`). */
function navigatesAway(a: HTMLAnchorElement | null): boolean {
  const href = a?.getAttribute("href")?.trim();
  if (!a || !href || href.startsWith("#") || /^javascript:/i.test(href)) {
    return false;
  }
  try {
    const url = new URL(a.href, location.href);
    if (url.href.split("#")[0] === location.href.split("#")[0]) return false;
  } catch {
    // An unparsable href: the browser decides.
  }
  return true;
}

/** The http(s) URL a click on `a` would open, or null (`mailto:`, a download). */
function pageUrlOf(a: HTMLAnchorElement | null): string | null {
  if (!a || a.hasAttribute("download") || !navigatesAway(a)) return null;
  try {
    const url = new URL(a.href, location.href);
    return /^https?:$/.test(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

export default defineStudioModule<WireframeIn, WireframeOut>((channel) => {
  const doc = document;
  const outline = doc.createElement("div");
  outline.dataset.decoWireframe = "outline";
  outline.style.cssText =
    "position:absolute;pointer-events:none;border-radius:2px;z-index:2147483647;display:none;";
  const badge = doc.createElement("div");
  badge.dataset.decoWireframe = "badge";
  badge.style.cssText =
    "position:absolute;pointer-events:none;color:white;font:11px/1 monospace;padding:2px 6px;border-radius:2px;z-index:2147483647;display:none;white-space:nowrap;max-width:240px;overflow:hidden;text-overflow:ellipsis;";

  /** The outlines of a phone (`wireframe:outlines`), and the room at the page's foot (`wireframe:inset`). */
  let names: string[] | null = null;
  let selected: number | null = null;
  let frameScale = 1;
  let inset: number | null = null;
  const layer = doc.createElement("div");
  layer.dataset.decoWireframe = "outlines";
  layer.style.cssText = "position:absolute;top:0;left:0;width:0;height:0;pointer-events:none;z-index:2147483646;";

  let active = false;
  /** While HTML swap replaces the document: no hover until it's done. */
  let swapping = false;
  let labels: string[] = [];
  let kinds: WireframeSectionKind[] = [];
  let candidates: (string[] | null)[] = [];
  let hovered: Element | null = null;
  let hoveredIndex: number | null = null;
  let kind: WireframeSectionKind = "normal";
  let label = "";
  let framePending = false;
  let clickSeq = 0;
  /**
   * The section a `wireframe:scroll-to` is still moving to. A refresh that
   * starts during that smooth scroll must keep the destination, not the
   * offset halfway there (the section above it).
   */
  let scrollTarget: number | null = null;
  let scrollHold: ScrollHold | null = null;
  const dropScrollTarget = () => {
    scrollTarget = null;
  };
  addEventListener("scrollend", dropScrollTarget, { passive: true });
  for (const type of ["wheel", "touchmove", "keydown"] as const) {
    addEventListener(type, dropScrollTarget, { capture: true, passive: true });
  }

  const isTopLevel = (el: Element) =>
    !el.parentElement?.closest(SECTION_SELECTOR);

  /** The editable sections, indexed like the page's sections array (unmapped: null). */
  const editableSections = (): (Element | null)[] => {
    const tops = Array.from(doc.querySelectorAll(SECTION_SELECTOR)).filter(
      isTopLevel,
    );
    if (!candidates.length) return tops;
    const domKeys = tops.map((s) => s.getAttribute("data-manifest-key"));
    return alignSections(candidates, domKeys).map((i) =>
      i === null ? null : (tops[i] ?? null),
    );
  };

  /** The outermost page section `el` is in, with its index; null outside an editable one. */
  const sectionAt = (
    el: Element | null,
  ): { section: Element; index: number } | null => {
    let found: Element | null = null;
    for (let node = el; node && node !== doc.body; node = node.parentElement) {
      if (node.matches(SECTION_SELECTOR)) found = node;
    }
    if (!found) return null;
    const index = editableSections().indexOf(found);
    return index < 0 ? null : { section: found, index };
  };

  /**
   * Tags the aligned sections while the panel edits the page (the editor's
   * sections are known), else clears every tag. Again on the next frame after
   * the DOM changes: a lazy section renders late, a site re-renders its own.
   */
  let tagFrame = 0;
  const retag = () => {
    cancelAnimationFrame(tagFrame);
    tagFrame = 0;
    tagSections(doc, active && candidates.length ? editableSections() : []);
    drawOutlines();
  };
  const observer =
    typeof MutationObserver === "undefined"
      ? null
      : new MutationObserver(() => {
          if (!tagFrame && !swapping) tagFrame = requestAnimationFrame(retag);
        });

  const displayKey = (section: Element) => {
    const key = section.getAttribute("data-manifest-key") || "section";
    if (LAZY_KEYS.some((lazy) => key.endsWith(lazy))) {
      const inner = section.querySelector(SECTION_SELECTOR);
      if (inner) return inner.getAttribute("data-manifest-key") || key;
    }
    return key;
  };

  const paint = (background: "bg" | "active" = "bg") => {
    const color = COLORS[kind] ?? COLORS.normal;
    outline.style.outline = `2px solid ${color.solid}`;
    outline.style.background = color[background];
    badge.style.background = color.solid;
  };

  /**
   * Whether `getBoundingClientRect()` includes the CSS `zoom` of the element
   * and its ancestors (standard zoom: Chrome 128+, Firefox), or gives the
   * element's own unzoomed lengths (the older zoom of WebKit and Chrome).
   * Measured once per activation with a hidden probe: a 10px child of a
   * `zoom: 2` box measures 20px with standard zoom.
   */
  let rectsZoomed: boolean | null = null;
  const rectIncludesZoom = (): boolean => {
    if (rectsZoomed !== null) return rectsZoomed;
    const probe = doc.createElement("div");
    probe.dataset.decoWireframe = "zoom-probe";
    probe.style.cssText =
      "position:absolute;visibility:hidden;pointer-events:none;top:0;left:0;zoom:2;";
    const child = doc.createElement("div");
    child.dataset.decoWireframe = "zoom-probe-child";
    child.style.cssText = "width:10px;height:10px;";
    probe.append(child);
    doc.documentElement.append(probe);
    rectsZoomed = child.getBoundingClientRect().width > 15;
    probe.remove();
    return rectsZoomed;
  };

  /** The product of the CSS `zoom` of `el` and of each ancestor. */
  const zoomOf = (el: Element): number => {
    let z = 1;
    for (let node: Element | null = el; node; node = node.parentElement) {
      z *= Number.parseFloat(getComputedStyle(node).zoom) || 1;
    }
    return z;
  };

  type Box = { top: number; left: number; width: number; height: number };
  /** `el`'s rect in viewport pixels, whichever zoom the engine has. */
  const viewportRect = (el: Element): Box => {
    const r = el.getBoundingClientRect();
    const z = rectIncludesZoom() ? 1 : zoomOf(el);
    return { top: r.top * z, left: r.left * z, width: r.width * z, height: r.height * z };
  };

  const setBox = (b: Box) =>
    Object.assign(outline.style, {
      display: "block",
      top: `${b.top}px`,
      left: `${b.left}px`,
      width: `${b.width}px`,
      height: `${b.height}px`,
    });

  /**
   * Document coordinates: the outline scrolls with the page, natively. The
   * outline is a child of `<html>`, not `<body>`: a site can zoom its body
   * (CSS `zoom`, to scale a desktop layout to the viewport), and that zoom
   * would scale these lengths a second time. The lengths are the section's
   * viewport rect over `<html>`'s own zoom (1 nearly always). Then the outline
   * is measured once, and a difference (an offset or a scale this did not
   * know) is corrected by the measured ratio. Once per place: no loop.
   */
  const place = (section: Element) => {
    const t = viewportRect(section);
    const zoom = zoomOf(doc.documentElement);
    let box: Box = {
      top: (t.top + scrollY) / zoom,
      left: (t.left + scrollX) / zoom,
      width: t.width / zoom,
      height: t.height / zoom,
    };
    setBox(box);
    const o = viewportRect(outline);
    if (o.width > 0 && o.height > 0 && box.width > 0 && box.height > 0) {
      // Viewport pixels for each pixel set on the outline.
      const kx = o.width / box.width;
      const ky = o.height / box.height;
      const next = {
        top: box.top + (t.top - o.top) / ky,
        left: box.left + (t.left - o.left) / kx,
        width: t.width / kx,
        height: t.height / ky,
      };
      const off = Math.max(...(["top", "left", "width", "height"] as const).map((k) => Math.abs(next[k] - box[k])));
      if (off > 0.5) {
        box = next;
        setBox(box);
      }
    }
    badge.textContent = label || displayKey(section);
    Object.assign(badge.style, {
      display: "block",
      top: `${Math.max(0, box.top - 20)}px`,
      left: `${box.left}px`,
    });
  };

  /** Outlines a section for a moment: someone came to it by a link. On the section itself, so it moves with it. */
  let endFlash = () => {};
  const flash = (section: Element, of: WireframeSectionKind) => {
    endFlash();
    const style = (section as HTMLElement).style;
    if (!style) return;
    const was = { outline: style.outline, outlineOffset: style.outlineOffset };
    style.outline = `4px solid ${(COLORS[of] ?? COLORS.normal).solid}`;
    style.outlineOffset = "-4px";
    const timer = setTimeout(() => endFlash(), FLASH_MS);
    endFlash = () => {
      clearTimeout(timer);
      Object.assign(style, was);
      endFlash = () => {};
    };
  };

  /** The section of a link that the page is brought to (landing.ts). */
  let landing: { index: number; stop(): void } | null = null;
  const land = (index: number) => {
    // Asked again (the page said that it is ready, twice): it is on its way.
    if (landing?.index === index) return;
    landing?.stop();
    landing = {
      index,
      stop: landOn({
        find: () => (swapping ? null : (editableSections()[index] ?? null)),
        go: (section) => {
          scrollHold?.release();
          scrollTarget = index;
          section.scrollIntoView({ behavior: "smooth", block: "start" });
        },
        arrived: (section) => flash(section, kinds[index] ?? "normal"),
        end: () => {
          landing = null;
          channel.send({ type: "wireframe:landed", sectionIndex: index });
        },
      }),
    };
  };

  const hide = () => {
    outline.style.display = "none";
    badge.style.display = "none";
  };

  const hover = (next: { section: Element; index: number } | null) => {
    const index = next?.index ?? null;
    hovered = next?.section ?? null;
    if (index !== hoveredIndex) {
      hoveredIndex = index;
      channel.send({ type: "wireframe:hover", sectionIndex: index });
    }
    if (!next) {
      hide();
      return;
    }
    label = labels[next.index] || "";
    kind = kinds[next.index] ?? "normal";
    paint();
    place(next.section);
  };

  /**
   * One box with a name for each section of the page. The boxes are reused: a
   * node added or removed runs `retag` again, which must then find nothing to do.
   */
  let drawFrame = 0;
  const drawOutlines = () => {
    cancelAnimationFrame(drawFrame);
    drawFrame = 0;
    const shown = active && names && candidates.length ? editableSections() : null;
    resized?.disconnect();
    if (!shown) {
      layer.remove();
      return;
    }
    if (!layer.firstChild) {
      // iOS sends no click for a tap on what does not look like a control.
      const style = doc.createElement("style");
      style.textContent = `${SECTION_SELECTOR},${SECTION_SELECTOR} *{cursor:pointer}`;
      layer.append(style);
    }
    while (layer.childElementCount - 1 > shown.length) layer.lastElementChild!.remove();
    while (layer.childElementCount - 1 < shown.length) {
      const box = doc.createElement("div");
      box.append(doc.createElement("span"));
      layer.append(box);
    }
    if (!layer.isConnected) doc.documentElement.append(layer);
    const zoom = zoomOf(doc.documentElement);
    const px = (n: number) => `${n / frameScale / zoom}px`;
    shown.forEach((section, i) => {
      const box = layer.children[i + 1] as HTMLElement;
      const tag = box.firstElementChild as HTMLElement;
      const at = section && viewportRect(section);
      if (!at || at.width < 1 || at.height < 1) {
        box.style.display = "none";
        return;
      }
      resized?.observe(section);
      const on = i === selected;
      box.style.cssText = `position:absolute;box-sizing:border-box;pointer-events:none;top:${(at.top + scrollY) / zoom}px;left:${(at.left + scrollX) / zoom}px;width:${at.width / zoom}px;height:${at.height / zoom}px;border:${px(on ? 2.5 : 1.5)} ${on ? "solid #0a6cff" : "dashed rgba(10,108,255,0.7)"};`;
      tag.style.cssText = `position:absolute;top:0;left:0;box-sizing:border-box;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:${px(3)} ${px(8)};border-radius:0 0 ${px(8)} 0;background:${on ? "#0a6cff" : "rgba(20,24,28,0.82)"};color:#fff;font:600 ${px(12)}/${px(16)} system-ui,sans-serif;letter-spacing:0;text-transform:none;`;
      const text = names?.[i] || displayKey(section);
      if (tag.textContent !== text) tag.textContent = text;
    });
  };
  const redraw = () => {
    if (names && active && !swapping && !drawFrame) drawFrame = requestAnimationFrame(drawOutlines);
  };
  const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => redraw());

  const applyInset = () => {
    if (inset !== null) doc.documentElement.style.paddingBottom = `${inset}px`;
  };

  const onMove = (event: MouseEvent) => {
    // A tap also moves the pointer: the outlines of a phone are enough.
    if (names) return;
    if (swapping || framePending) return;
    framePending = true;
    const target = event.target as Element | null;
    requestAnimationFrame(() => {
      framePending = false;
      if (!active || swapping || !target || target === outline) return;
      if (target === badge) return;
      const next = sectionAt(target);
      if (next?.section === hovered) return;
      hover(next);
    });
  };

  /** Window scrolls move the outline natively; a nested scroller or a resize doesn't. */
  const onReflow = () => {
    // A sticky section moves over the page.
    redraw();
    if (!hovered || outline.style.display === "none" || framePending) return;
    framePending = true;
    requestAnimationFrame(() => {
      framePending = false;
      if (hovered && outline.style.display !== "none") place(hovered);
    });
  };

  const onOut = (event: MouseEvent) => {
    const to = event.relatedTarget;
    if (!to || to === doc.documentElement) hover(null);
  };

  /** Observes clicks to select a section; never cancels the page's own handlers. */
  const onClick = (event: MouseEvent) => {
    const target = event.target as Element | null;
    if (!target || target === outline || target === badge) return;
    const anchor = target.closest?.("a") ?? null;
    if (navigatesAway(anchor)) event.preventDefault();
    const at = sectionAt(target);
    const href = pageUrlOf(anchor);
    if (at) {
      paint("active");
      setTimeout(() => paint(), 400);
    }
    if (href) {
      channel.send({
        type: "wireframe:link",
        href,
        sectionIndex: at?.index ?? null,
        manifestKey: at?.section.getAttribute("data-manifest-key") ?? undefined,
      });
      return;
    }
    if (!at) return;
    clickSeq++;
    channel.send({
      type: "wireframe:select",
      sectionIndex: at.index,
      manifestKey: at.section.getAttribute("data-manifest-key") || "",
      clickSeq,
    });
  };

  /**
   * Nothing to edit (the panel is closed, or the page is not in the CMS): a
   * plain click on a link still goes through the editor, so the panel and the
   * preview stay on the same page. A new-tab click stays the browser's.
   */
  const onBrowseClick = (event: MouseEvent) => {
    if (active || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = (event.target as Element | null)?.closest?.("a") ?? null;
    if (anchor?.target && anchor.target !== "_self") return;
    const href = pageUrlOf(anchor);
    if (!href) return;
    event.preventDefault();
    channel.send({ type: "wireframe:link", href, sectionIndex: null });
  };

  const onSubmit = (event: Event) => event.preventDefault();

  const onSwap = (event: Event) => {
    const { phase } = (event as CustomEvent<HtmlSwapEventDetail>).detail ?? {};
    if (phase === "start") {
      swapping = true;
      hide();
      // Heading to a section: its place is kept below, once the new content is in.
      if (scrollTarget !== null) {
        scrollHold?.release();
        scrollHold = null;
        return;
      }
      // A refresh that supersedes another keeps the offset already held.
      if (!scrollHold?.renew()) scrollHold = holdScroll(scrollX, scrollY);
      return;
    }
    if (phase !== "end") return;
    swapping = false;
    applyInset();
    if (scrollTarget !== null) {
      const target = scrollTarget;
      requestAnimationFrame(() => {
        if (scrollTarget !== target) return;
        editableSections()[target]?.scrollIntoView({ behavior: "instant", block: "start" });
        scrollTarget = null;
      });
    }
    scrollHold?.settle();
    // The old outline went with the old document (HTML swap replaces all of `<html>`).
    if (active) doc.documentElement.append(outline, badge);
    hover(null);
    // A swapped document's sections are new elements; a router's re-render keeps them (and their tags) until now.
    retag();
  };

  const activate = () => {
    if (active) return;
    active = true;
    rectsZoomed = null;
    // Not in `<body>`: a body's CSS `zoom` would scale the outline (`place`).
    doc.documentElement.append(outline, badge);
    doc.addEventListener("mousemove", onMove, true);
    doc.addEventListener("mouseout", onOut, true);
    doc.addEventListener("click", onClick, true);
    doc.addEventListener("submit", onSubmit, true);
    addEventListener("scroll", onReflow, { capture: true, passive: true });
    addEventListener("resize", onReflow, { passive: true });
    observer?.observe(doc.documentElement, { childList: true, subtree: true });
    retag();
  };

  const deactivate = () => {
    if (!active) return;
    active = false;
    hover(null);
    outline.remove();
    badge.remove();
    doc.removeEventListener("mousemove", onMove, true);
    doc.removeEventListener("mouseout", onOut, true);
    doc.removeEventListener("click", onClick, true);
    doc.removeEventListener("submit", onSubmit, true);
    removeEventListener("scroll", onReflow, { capture: true });
    removeEventListener("resize", onReflow);
    observer?.disconnect();
    retag();
  };

  scrollHold = keepScroll();
  addEventListener(HTML_SWAP_EVENT, onSwap);
  doc.addEventListener("click", onBrowseClick, true);
  channel.on((message) => {
    switch (message.type) {
      case "wireframe:activate":
        activate();
        return;
      case "wireframe:deactivate":
        deactivate();
        return;
      case "wireframe:clear-hover":
        hover(null);
        return;
      case "wireframe:scroll-to": {
        if (!Number.isInteger(message.sectionIndex)) return;
        if (message.flash) {
          land(message.sectionIndex);
          return;
        }
        landing?.stop();
        landing = null;
        scrollHold?.release();
        const section = editableSections()[message.sectionIndex];
        if (!section) return;
        scrollTarget = message.sectionIndex;
        section.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
      case "wireframe:outlines":
        names = Array.isArray(message.names) ? message.names : null;
        selected = Number.isInteger(message.selected) ? message.selected : null;
        frameScale = message.scale > 0 ? message.scale : 1;
        if (names) hover(null);
        drawOutlines();
        return;
      case "wireframe:inset":
        {
          const was = inset ?? 0;
          const room = Number.isFinite(message.bottom) ? Math.max(0, message.bottom) : 0;
          if (!room && inset !== null) doc.documentElement.style.removeProperty("padding-bottom");
          inset = room || null;
          applyInset();
          // The page was too short to bring the section asked for to the top; now it is not.
          if (room > was && scrollTarget !== null) editableSections()[scrollTarget]?.scrollIntoView({ behavior: "smooth", block: "start" });
        }
        return;
      case "wireframe:sections": {
        labels = Array.isArray(message.labels) ? message.labels : [];
        kinds = Array.isArray(message.kinds) ? message.kinds : [];
        candidates = Array.isArray(message.keys) ? message.keys : [];
        retag();
        if (!hovered) return;
        const index = editableSections().indexOf(hovered);
        hoveredIndex = index < 0 ? null : index;
        if (index < 0) {
          hover(null);
          return;
        }
        label = labels[index] || "";
        kind = kinds[index] ?? "normal";
        paint();
        if (outline.style.display !== "none") place(hovered);
        return;
      }
    }
  });
});
