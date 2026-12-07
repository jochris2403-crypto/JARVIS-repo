import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ChatEvent } from '@jarvis/shared';
import { describeTool } from './chat-format';
import { applyEvent, attachmentLabel, chatItems, useChatStore } from './chat-store';
import { Markdown } from './markdown';

describe('chat history', () => {
  it('merges streamed text and pairs tool calls with their results', () => {
    let events: ChatEvent[] = [];
    const stream: ChatEvent[] = [
      { kind: 'user', text: 'fix it', attachments: ['src/a.ts:3-5'] },
      { kind: 'text', id: 'm1:0', delta: 'Looking ' },
      { kind: 'text', id: 'm1:0', delta: 'now.' },
      { kind: 'tool', id: 't1', name: 'Edit', input: { file_path: 'a.ts' } },
      { kind: 'toolResult', id: 't1', ok: true, output: 'done' },
      { kind: 'denied', tools: [{ name: 'Bash', detail: 'npm test' }] },
      { kind: 'done', costUsd: 0.02, error: null },
    ];
    for (const e of stream) events = applyEvent(events, e);
    expect(events).toHaveLength(6);
    const items = chatItems(events);
    expect(items.map((i) => i.kind)).toEqual(['user', 'text', 'tool', 'denied', 'done']);
    expect(items[0]).toMatchObject({ attachments: ['src/a.ts:3-5'] });
    expect(items[1]).toMatchObject({ text: 'Looking now.' });
    expect(items[2]).toMatchObject({ result: { ok: true, output: 'done' } });
  });

  it('labels attachments and replaces the same one again', () => {
    useChatStore.getState().clearAttachments();
    const sel = { kind: 'selection' as const, path: 'src/a.ts', fromLine: 3, toLine: 5, text: 'x' };
    expect(attachmentLabel(sel)).toBe('src/a.ts:3-5');
    expect(attachmentLabel({ ...sel, toLine: 3 })).toBe('src/a.ts:3');
    useChatStore.getState().attach(sel);
    useChatStore.getState().attach({ ...sel, text: 'y' });
    useChatStore.getState().attach({ kind: 'file', path: 'src/a.ts' });
    const list = useChatStore.getState().attachments;
    expect(list.map((a) => a.label)).toEqual(['src/a.ts:3-5', 'src/a.ts']);
    expect(list[0]).toMatchObject({ text: 'y' });
    useChatStore.getState().detach(list[1]!.key);
    expect(useChatStore.getState().attachments).toHaveLength(1);
  });

  it('describes tool calls in a line', () => {
    expect(describeTool('Bash', { command: 'npm test' })).toBe('Run npm test');
    expect(describeTool('Read', { file_path: 'src/a.ts' })).toBe('Read src/a.ts');
    expect(describeTool('Mystery', {})).toBe('Mystery');
  });
});

describe('chat markdown', () => {
  it('renders code, lists and links without injecting markup', () => {
    render(
      <Markdown
        text={
          'Use `npm test`, **always**.\n\n- one\n- two\n\n```ts\nconst a = 1;\n```\n[docs](https://example.com) <img src=x onerror=alert(1)>'
        }
      />,
    );
    expect(screen.getByText('npm test').tagName).toBe('CODE');
    expect(screen.getByText('always').tagName).toBe('STRONG');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('const a = 1;').closest('pre')).not.toBeNull();
    expect(screen.getByRole('link', { name: 'docs' })).toHaveAttribute(
      'href',
      'https://example.com',
    );
    expect(document.querySelector('img')).toBeNull();
  });
});
