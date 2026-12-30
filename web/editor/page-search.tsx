// The search of the site's pages, by name and by path. Accents and capital letters do not count. The desktop picker
// (web/editor/page-picker.tsx) and the phone's page list (web/editor/content.tsx) find the same pages.
import { addressFrom, looksLikeAddress, pagesForAddress } from "./path-params";

interface Named {
  label: string;
  path: string;
}

/** The text with one plain letter for each of its letters, so that a match has the same place in the text on the screen
 * (which is `text.normalize("NFC")`). */
export function plainText(text: string): string {
  const nfc = text.normalize("NFC");
  if (/^[\x20-\x7e]*$/.test(nfc)) return nfc.toLowerCase();
  let out = "";
  // By code unit: half of an emoji stays as it is.
  for (let i = 0; i < nfc.length; i++) out += nfc[i]!.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()[0] ?? nfc[i]!;
  return out;
}

// A site can have thousands of pages, and each letter looks through all of them.
const plain = new WeakMap<Named, { label: string; path: string }>();
function plainOf(p: Named) {
  let at = plain.get(p);
  if (!at) plain.set(p, (at = { label: plainText(p.label), path: plainText(p.path) }));
  return at;
}

const wordsOf = (query: string) => plainText(query).split(/\s+/).filter(Boolean);

/** The pages whose name or path has each word of `query`, in their order. */
export function searchPages<P extends Named>(pages: readonly P[], query: string): P[] {
  const words = wordsOf(query);
  return pages.filter((p) => {
    const at = plainOf(p);
    return words.every((w) => at.label.includes(w) || at.path.includes(w));
  });
}

const decoded = (path: string) => {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
};

export interface PageHits<P> {
  /** The pages that answer a pasted link, and the address that they open at. */
  address: string | null;
  at: P[];
  /** The other pages that have the words, the names that start with the first word first. */
  rest: P[];
  /** What to mark in the names and the paths. */
  words: string[];
}

/** What the phone's search finds: also the page of a pasted link, first. */
export function findPages<P extends Named>(pages: readonly P[], query: string): PageHits<P> {
  const address = looksLikeAddress(query) ? addressFrom(query) : null;
  const at = address ? pagesForAddress(pages, address) : [];
  // Of a whole link, only the path is in the list of pages. The home page's is in every path: it finds no other.
  const typed = query.trim().split(/[?#]/)[0]!;
  const path = address && decoded(address.split("?")[0]!);
  const words = !path || typed.startsWith("/") || path === `/${typed}` ? wordsOf(address ? typed : query) : path === "/" ? [] : wordsOf(path);
  const first = words[0] ?? "";
  const rank = (p: P) => {
    const name = plainOf(p).label;
    return name.startsWith(first) ? 0 : name.includes(` ${first}`) ? 1 : name.includes(first) ? 2 : 3;
  };
  const rest = words.length ? searchPages(pages, words.join(" ")).filter((p) => !at.includes(p)) : [];
  return { address, at, rest: rest.map((p) => [rank(p), p] as const).sort((a, b) => a[0] - b[0]).map(([, p]) => p), words };
}

/** `text` with the letters that the search found marked. */
export function Marked({ text, words }: { text: string; words: readonly string[] }) {
  const parts = markedParts(text, words);
  return parts.map((p, i) => (p.hit ? <mark key={i} className="rounded-[3px] bg-warning/30 font-semibold text-inherit">{p.text}</mark> : p.text));
}

export function markedParts(text: string, words: readonly string[]): { text: string; hit: boolean }[] {
  const shown = text.normalize("NFC");
  const at = plainText(text);
  const on = new Array<boolean>(shown.length).fill(false);
  for (const w of words) for (let i = at.indexOf(w); i >= 0; i = at.indexOf(w, i + 1)) on.fill(true, i, i + w.length);
  const out: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < shown.length; i++) {
    const last = out.at(-1);
    if (last?.hit === on[i]) last!.text += shown[i];
    else out.push({ text: shown[i]!, hit: on[i]! });
  }
  return out;
}
