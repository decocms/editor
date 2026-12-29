import { useEffect, useState } from "react";
import type { MonitorTransport } from "./monitor";

/** A release author as Studio's members name them (`GET monitor/people`: user id → person). */
export type Person = { name: string | null; email: string | null; image: string | null };

/** Up to two initials of a name ("Ana Souza" → "AS", "ana@x.com" → "A"). */
export function initialsOf(name: string): string {
  const words = name.replace(/@.*$/, "").split(/[\s._-]+/).filter(Boolean);
  return (words.length > 1 ? words[0]![0]! + words.at(-1)![0]! : (words[0] ?? name).slice(0, 1)).toUpperCase() || "·";
}

/** Who made a release: the member behind its author (a Studio user id, or an email in older records); null when
 * it can't be named (a raw user id is never shown). */
export function authorOf(author: string | null | undefined, people: Map<string, Person>): Person | null {
  const a = author?.trim();
  if (!a) return null;
  const known = people.get(a);
  if (known && (known.name || known.email)) return known;
  if (a.includes("@")) return [...people.values()].find((p) => p.email === a) ?? { name: null, email: a, image: null };
  return null;
}

/** A short label for a release author: the member's name, else the email's local part; null when unknown. */
export function authorLabel(author: string | null | undefined, people: Map<string, Person>): string | null {
  const who = authorOf(author, people);
  return who?.name?.trim() || who?.email?.split("@")[0] || null;
}

/** Reads the org's members (`monitor/people`). Resolves to the map, or rejects with the HTTP status / error;
 * 403/404 (can't list members, older server) resolve to an empty map. */
export async function readPeople(call: MonitorTransport): Promise<Map<string, Person>> {
  const { status, body } = await call("people", {});
  const p = (body as { people?: Record<string, Person> } | null)?.people;
  if (status === 200 && p && typeof p === "object") return new Map(Object.entries(p));
  if (status >= 500 || status === 429) throw new Error(`HTTP ${status}`);
  return new Map();
}

/** One read of the members for every part of the page that shows a name, for 5 minutes. A failed read is not kept. */
const reads = new WeakMap<MonitorTransport, { at: number; people: Promise<Map<string, Person>> }>();
const KEEP_MS = 5 * 60_000;
function sharedPeople(call: MonitorTransport): Promise<Map<string, Person>> {
  const had = reads.get(call);
  if (had && Date.now() - had.at < KEEP_MS) return had.people;
  const people = readPeople(call);
  reads.set(call, { at: Date.now(), people });
  people.catch(() => reads.get(call)?.people === people && reads.delete(call));
  return people;
}

/** The org's members by user id; empty until read, without a transport, or when unreadable (`onError` is told). */
export function usePeople(call: MonitorTransport | null, onError?: (e: unknown) => void): Map<string, Person> {
  const [people, setPeople] = useState<Map<string, Person>>(() => new Map());
  useEffect(() => {
    if (!call) return;
    let live = true;
    sharedPeople(call).then(
      (m) => live && setPeople(m),
      (e: unknown) => live && onError?.(e),
    );
    return () => {
      live = false;
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- onError is a notifier, not an input
  }, [call]);
  return people;
}
