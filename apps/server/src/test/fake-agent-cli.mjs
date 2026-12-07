#!/usr/bin/env node
// A stand-in for Claude Code and GitHub Copilot CLI in tests: it speaks Claude Code's
// stream-json print mode (or Copilot's `-p`), echoes the prompt it got, and edits files
// when the prompt asks with lines like `EDIT path`, `CREATE path`, `RUN command`, `SLOW`.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const args = process.argv.slice(2);
if (process.env.FAKE_AGENT_LOG) {
  fs.appendFileSync(process.env.FAKE_AGENT_LOG, `${JSON.stringify({ args, cwd: process.cwd() })}\n`);
}
if (args[0] === '--version') {
  console.log('9.9.9 (fake agent)');
  process.exit(0);
}
if (args[0] === 'auth' && args[1] === 'status') {
  const out = process.env.FAKE_AGENT_LOGGED_OUT
    ? { loggedIn: false }
    : { loggedIn: true, authMethod: 'claude.ai', email: 'never-shown@example.com' };
  console.log(JSON.stringify(out));
  process.exit(process.env.FAKE_AGENT_LOGGED_OUT ? 1 : 0);
}

/** Does what the prompt's command lines ask; returns tool calls made. */
function act(prompt) {
  const calls = [];
  for (const line of prompt.split('\n')) {
    const m = /^(EDIT|CREATE|RUN) (.+)$/.exec(line.trim());
    if (!m) continue;
    const [, verb, arg] = m;
    if (verb === 'RUN') {
      calls.push({ name: 'Bash', input: { command: arg }, denied: true });
      continue;
    }
    const file = path.resolve(process.cwd(), arg);
    if (verb === 'CREATE') {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'created by the agent\nsecond line\n');
      calls.push({ name: 'Write', input: { file_path: file, content: '…' } });
      continue;
    }
    // Two separate changes: the first line in capitals, a new last line.
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines[0] = lines[0].toUpperCase();
    const text = lines.join('\n');
    fs.writeFileSync(file, `${text}${text.endsWith('\n') ? '' : '\n'}added by the agent\n`);
    calls.push({ name: 'Edit', input: { file_path: file, old_string: '…', new_string: '…' } });
  }
  return calls;
}

if (!args.includes('--input-format')) {
  // Copilot CLI: `copilot -p PROMPT …`, plain text out.
  const prompt = args[args.indexOf('-p') + 1] ?? '';
  const calls = act(prompt);
  process.stdout.write(`Copilot here. I made ${calls.length} change(s).\n`);
  process.stdout.write(`PROMPT-ECHO\n${prompt}\n`);
  process.exit(0);
}

// Claude Code: stream-json in and out.
const out = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const session = process.env.FAKE_AGENT_SESSION ?? 'fake-session-1';
let turn = 0;
let waiting = null;
const rl = readline.createInterface({ input: process.stdin });
out({ type: 'system', subtype: 'init', session_id: session, cwd: process.cwd(), model: 'fake-model', apiKeySource: 'none' });
rl.on('line', async (line) => {
  const m = JSON.parse(line);
  if (m.type === 'control_request' && m.request?.subtype === 'interrupt') {
    if (waiting) waiting();
    return;
  }
  if (m.type !== 'user') return;
  turn++;
  const prompt = String(m.message.content);
  const id = `msg${turn}`;
  out({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start', message: { id } } });
  for (const part of ['Working on it. ', `PROMPT-ECHO\n${prompt}\n`]) {
    out({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: part } } });
  }
  if (prompt.includes('SLOW')) {
    const stopped = await new Promise((resolve) => {
      waiting = () => resolve(true);
      setTimeout(() => resolve(false), 20_000);
    });
    waiting = null;
    if (stopped) {
      out({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Interrupted'] });
      return;
    }
  }
  const denials = [];
  act(prompt).forEach((call, i) => {
    const toolId = `tool${turn}-${i}`;
    out({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: toolId, name: call.name, input: call.input }] } });
    if (call.denied) denials.push({ tool_name: call.name, tool_use_id: toolId, tool_input: call.input });
    out({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: toolId, is_error: !!call.denied, content: call.denied ? 'Permission denied' : 'done' }] } });
  });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0.0123, permission_denials: denials });
});
rl.on('close', () => process.exit(0));
