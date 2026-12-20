export function tokens(text: string): string[] {
  const out: string[] = [];
  for (const t of text.split(' ')) if (t !== '') out.push(t);
  return out;
}
