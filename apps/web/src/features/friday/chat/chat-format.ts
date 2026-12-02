/** One line for what a tool call does: "Read src/app.ts", "Run npm test". */
export function describeTool(name: string, input: Record<string, unknown>): string {
  const str = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '');
  const file = str('file_path') || str('notebook_path') || str('path');
  switch (name) {
    case 'Read':
      return `Read ${file}`;
    case 'Edit':
    case 'MultiEdit':
      return `Edit ${file}`;
    case 'Write':
      return `Write ${file}`;
    case 'Bash':
      return `Run ${str('command')}`;
    case 'Grep':
      return `Search for ${str('pattern')}${file ? ` in ${file}` : ''}`;
    case 'Glob':
      return `Find files ${str('pattern')}`;
    case 'WebFetch':
      return `Fetch ${str('url')}`;
    case 'WebSearch':
      return `Search the web for ${str('query')}`;
    case 'TodoWrite':
      return 'Update the plan';
    case 'Task':
    case 'Agent':
      return `Delegate: ${str('description')}`;
    default:
      return name;
  }
}
