export function translateSidebarLabel(
  label: string,
  keys: Record<string, string>,
  translate: (key: string) => string,
): string {
  const key = keys[label];
  return key ? translate(key) : label;
}
