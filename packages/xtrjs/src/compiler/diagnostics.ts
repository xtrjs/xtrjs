import { help } from './codes.ts';

export type Diagnostic = {
  file: string;
  line: number;
  col: number;
  code: string;
  message: string;
};

/** `file:line:col CODE message` and, for TSN codes, a `  help: …` line with its page. */
export function formatDiagnostic(d: Diagnostic): string {
  const h = help(d.code);
  return `${d.file}:${d.line}:${d.col} ${d.code} ${d.message}${h ? `\n  help: ${h}` : ''}`;
}
