/**
 * Has the admin typed the org's name closely enough to delete it?
 *
 * Case and spacing are forgiven: HornsLink names carry double spaces and odd
 * capitals nobody can see to copy, and the point is that they meant this org.
 * Shared so the app's button and the server can't disagree.
 */
export function orgNameMatches(typed: string, name: string): boolean {
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  return norm(typed) !== '' && norm(typed) === norm(name);
}
