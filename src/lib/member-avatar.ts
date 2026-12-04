/** Local initials image; member names and IDs stay within the application. */
export function buildMemberAvatarUrl(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const initials = words.length > 1
    ? `${Array.from(words[0])[0]}${Array.from(words[1])[0]}`
    : Array.from(words[0] ?? "M").slice(0, 2).join("");
  const escapedInitials = initials.toLocaleUpperCase().replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&apos;",
  })[character]!);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" rx="64" fill="#f97316"/><text x="64" y="66" text-anchor="middle" dominant-baseline="central" fill="#fff" font-family="Arial,sans-serif" font-size="48" font-weight="600">${escapedInitials}</text></svg>`;
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

export const MAX_MEMBER_PHOTO_BYTES = 512_000;

export const ALLOWED_MEMBER_PHOTO_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);
