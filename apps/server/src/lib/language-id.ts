import path from 'node:path';

/** VS Code-style language ids, which Claude Code and Copilot expect. */
const LANGUAGES: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescriptreact',
  js: 'javascript',
  jsx: 'javascriptreact',
  mjs: 'javascript',
  json: 'json',
  md: 'markdown',
  java: 'java',
  jsp: 'jsp',
  py: 'python',
  css: 'css',
  html: 'html',
  xml: 'xml',
  sql: 'sql',
  sh: 'shellscript',
  yml: 'yaml',
  yaml: 'yaml',
  go: 'go',
  rs: 'rust',
};

export function languageOf(p: string): string {
  return LANGUAGES[path.extname(p).slice(1).toLowerCase()] ?? 'plaintext';
}
