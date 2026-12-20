/** The path part of an address the page asked for, or null if it can't be read, as with a broken % sign. */
export function pathOf(address: string): string | null {
  try {
    return decodeURIComponent(new URL(address).pathname);
  } catch {
    return null;
  }
}
