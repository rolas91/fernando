export function documentsForProject(
  current: string[],
  previous: string[] = [],
  selected: string[] = [],
): string[] {
  const inherited = new Set(previous);
  return [...new Set([...current.filter((url) => !inherited.has(url)), ...selected])];
}

export function isProjectDocument(url: string): boolean {
  return url.includes('/work-orders/project-documents/');
}
