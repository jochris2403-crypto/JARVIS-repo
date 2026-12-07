import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DebugServerMessage, DebugSessionInfo } from '@jarvis/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DebugService } from './debug.service.js';
import {
  describe as describeValue,
  hitCondition,
  logpointCondition,
  urlRegexFor,
} from './js-session.js';

const logger = { debug() {}, info() {}, warn() {}, error() {} } as never;

let dir: string;
let service: DebugService;
let messages: DebugServerMessage[];

const SCRIPT = `function add(a, b) {
  const sum = a + b;
  return sum;
}
let total = 0;
for (let i = 1; i <= 3; i++) {
  total = add(total, i);
}
console.log('total', total);
try { JSON.parse('{'); } catch (e) { console.log('caught'); }
`;

beforeEach(() => {
  // realpath: on macOS the temp folder is a symlink (/var → /private/var).
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stark-js-debug-')));
  fs.writeFileSync(path.join(dir, 'main.js'), SCRIPT);
  service = new DebugService({ dataDir: path.join(dir, 'data'), logger, allowLaunch: true });
  messages = [];
  service.subscribe((m) => messages.push(m));
});

afterEach(async () => {
  await service.stopAll();
  fs.rmSync(dir, { recursive: true, force: true });
});

function sessionState(id: string): DebugSessionInfo | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.t === 'sessions') return m.sessions.find((s) => s.id === id);
  }
  return undefined;
}

async function until<T>(get: () => T | undefined | false, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v) return v;
    if (Date.now() > end) throw new Error('Timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
}

const output = () =>
  messages
    .filter((m): m is Extract<DebugServerMessage, { t: 'output' }> => m.t === 'output')
    .map((m) => m.text)
    .join('');

describe('helpers', () => {
  it('matches a file by path and file URL', () => {
    const re = new RegExp(urlRegexFor('/a b/c.js'));
    expect(re.test('/a b/c.js')).toBe(true);
    expect(re.test('file:///a%20b/c.js')).toBe(true);
    expect(re.test('file:///a%20b/c.jsx')).toBe(false);
  });

  it('turns logpoints and hit counts into conditions', () => {
    expect(logpointCondition('x is {x}')).toBe('(console.log(`x is ${x}`), false)');
    expect(logpointCondition('`a`', 'y > 1')).toBe('(y > 1) && (console.log(`\\`a\\``), false)');
    expect(hitCondition('>2', 'k')).toContain('> 2');
    expect(hitCondition('%3', 'k')).toContain('% 3 === 0');
    expect(hitCondition('abc', 'k')).toBeNull();
  });

  it('describes values as the Variables view shows them', () => {
    expect(describeValue({ type: 'string', value: 'hi' })).toBe('"hi"');
    expect(describeValue({ type: 'object', subtype: 'null' })).toBe('null');
    expect(describeValue({ type: 'number', unserializableValue: 'NaN' })).toBe('NaN');
  });
});

describe('Node.js debugging', () => {
  it('stops at a breakpoint, shows the stack and variables, steps and evaluates', async () => {
    const file = path.join(dir, 'main.js');
    service.breakpoints.set(file, [{ line: 2, enabled: true, condition: 'b === 2' }]);
    const info = await service.launch({ type: 'node', request: 'launch', program: file });
    const stopped = await until(
      () => sessionState(info.id)?.state === 'stopped' && sessionState(info.id),
    );
    expect(stopped.reason).toBe('breakpoint');
    expect(service.breakpoints.get(file)[0]?.verified).toBe(true);

    const stack = (await service.request(info.id, 'stackTrace', { threadId: 1 })) as {
      stackFrames: { id: number; name: string; line: number; source: { path?: string } }[];
    };
    expect(stack.stackFrames[0]).toMatchObject({ name: 'add', line: 2, source: { path: file } });
    expect(stack.stackFrames[1]?.line).toBe(7);

    const scopes = (await service.request(info.id, 'scopes', { frameId: 1 })) as {
      scopes: { name: string; variablesReference: number }[];
    };
    expect(scopes.scopes[0]?.name).toBe('Local');
    const vars = (await service.request(info.id, 'variables', {
      variablesReference: scopes.scopes[0]!.variablesReference,
    })) as { variables: { name: string; value: string }[] };
    expect(vars.variables.find((v) => v.name === 'b')?.value).toBe('2');
    expect(vars.variables.find((v) => v.name === 'a')?.value).toBe('1');

    const ev = (await service.request(info.id, 'evaluate', {
      expression: 'a * 10 + b',
      frameId: 1,
      context: 'watch',
    })) as { result: string };
    expect(ev.result).toBe('12');

    // Set Value: b becomes 40, so the sum (and the total) change.
    await service.request(info.id, 'setVariable', {
      variablesReference: scopes.scopes[0]!.variablesReference,
      name: 'b',
      value: '40',
    });

    await service.action(info.id, 'next');
    const stepped = await until(
      () => sessionState(info.id)?.reason === 'step' && sessionState(info.id),
    );
    expect(stepped.state).toBe('stopped');
    const after = (await service.request(info.id, 'stackTrace', { threadId: 1 })) as {
      stackFrames: { line: number }[];
    };
    expect(after.stackFrames[0]?.line).toBe(3);
    const sum = (await service.request(info.id, 'evaluate', { expression: 'sum', frameId: 1 })) as {
      result: string;
    };
    expect(sum.result).toBe('41');

    await service.action(info.id, 'continue');
    await until(() => sessionState(info.id)?.state === 'ended' || !sessionState(info.id));
    expect(output()).toContain('total 44');
  }, 30_000);

  it('logs through a logpoint without stopping, and pauses on caught exceptions', async () => {
    const file = path.join(dir, 'main.js');
    service.breakpoints.set(file, [{ line: 3, enabled: true, logMessage: 'sum={sum}' }]);
    service.breakpoints.setExceptionFilters('node', ['all']);
    const info = await service.launch({ type: 'node', request: 'launch', program: file });
    const stopped = await until(
      () => sessionState(info.id)?.state === 'stopped' && sessionState(info.id),
    );
    expect(stopped.reason).toBe('exception');
    expect(stopped.description).toMatch(/JSON/);
    expect(output()).toContain('sum=1');
    expect(output()).toContain('sum=6');
    await service.action(info.id, 'stop');
    await until(() => sessionState(info.id)?.state === 'ended' || !sessionState(info.id));
  }, 30_000);

  it('stops on entry when asked, and runs to a line', async () => {
    const file = path.join(dir, 'main.js');
    const info = await service.launch({
      type: 'node',
      request: 'launch',
      program: file,
      stopOnEntry: true,
    });
    await until(() => sessionState(info.id)?.state === 'stopped');
    await service.request(info.id, 'stark/runToLine', { path: file, line: 9 });
    await until(() => {
      const s = sessionState(info.id);
      return s?.state === 'stopped' && s.reason === 'step';
    });
    const stack = (await service.request(info.id, 'stackTrace', { threadId: 1 })) as {
      stackFrames: { line: number }[];
    };
    expect(stack.stackFrames[0]?.line).toBe(9);
    await service.action(info.id, 'stop');
  }, 30_000);
});
