export function tokens(text: string): string[] {
  return text.trim().split(/\s+/);
}
