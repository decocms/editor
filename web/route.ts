// The page's address in parts: `/:org/:site/:section`.

/** One part of an address, decoded. A part with a broken `%` escape stays as it is: it names nothing that exists. */
export function decodePart(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** The parts of a path, decoded. */
export const pathParts = (pathname: string): string[] => pathname.split("/").filter(Boolean).map(decodePart);
