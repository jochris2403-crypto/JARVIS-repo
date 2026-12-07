import { CHAT_AGENTS, type ChatAgentStatus, type ChatStatus } from '@jarvis/shared';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatAccount } from './chat-account';
import { agentReady } from './chat-status';
import { useChatStore } from './chat-store';

const status = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/api/chat', () => ({ chatStatus: () => Promise.resolve(status.current) }));
vi.mock('@/api/terminal', () => ({ terminalInfo: () => Promise.resolve({ available: true }) }));

function agent(id: 'claude' | 'copilot', o: Partial<ChatAgentStatus>): ChatAgentStatus {
  const meta = CHAT_AGENTS.find((a) => a.id === id)!;
  return {
    id,
    label: meta.label,
    installed: false,
    command: null,
    version: null,
    signedIn: null,
    authMethod: null,
    installCommand: meta.installCommand,
    loginCommand: meta.loginCommand,
    docs: meta.docs,
    ...o,
  };
}

function show(claude: Partial<ChatAgentStatus>) {
  const s: ChatStatus = {
    available: true,
    agents: [agent('claude', claude), agent('copilot', {})],
  };
  status.current = s;
  useChatStore.getState().setStatus(s);
  render(<ChatAccount />);
}

describe('setting up the chat agent', () => {
  beforeEach(() => useChatStore.getState().setAgent('claude'));

  it('offers to install a missing CLI, in the terminal', async () => {
    show({});
    expect(screen.getByRole('listitem', { name: 'Claude Code' })).toHaveTextContent(
      'Not installed',
    );
    expect(await screen.findByRole('button', { name: /Install in the terminal/ })).toBeVisible();
    expect(screen.getByText(CHAT_AGENTS[0]!.installCommand)).toBeVisible();
  });

  it('offers to sign in when the CLI is signed out', async () => {
    show({ installed: true, command: '/x/claude', signedIn: false });
    expect(await screen.findByRole('button', { name: /Sign in in the terminal/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: /Install/ })).toBeNull();
  });

  it('is ready once installed and signed in (or not known to be signed out)', () => {
    show({ installed: true, command: '/x/claude', signedIn: true, authMethod: 'claude.ai' });
    expect(screen.getByText(/Signed in \(claude\.ai\)/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /Sign in in the terminal/ })).toBeNull();
    expect(agentReady(agent('claude', { installed: true, signedIn: true }))).toBe(true);
    expect(agentReady(agent('copilot', { installed: true, signedIn: null }))).toBe(true);
    expect(agentReady(agent('claude', { installed: true, signedIn: false }))).toBe(false);
    expect(agentReady(agent('claude', {}))).toBe(false);
  });
});
