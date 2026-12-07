import { describe, expect, it } from 'vitest';
import { redactSecrets } from './channel-logs.js';

describe('redactSecrets', () => {
  it('hides credentials in URLs, authorization headers and password fields', () => {
    expect(redactSecrets('hg clone https://ada%40x.com:p%40ss@repo.example/a -b master')).toBe(
      'hg clone https://***@repo.example/a -b master',
    );
    expect(redactSecrets('Authorization: Bearer abc.def')).toBe('Authorization: Bearer ***');
    expect(redactSecrets('{"password":"hunter2","user":"ada"}')).toBe(
      '{"password":"***","user":"ada"}',
    );
    expect(redactSecrets('pwd=hunter2&x=1')).toBe('pwd=***&x=1');
  });

  it('leaves ordinary output alone', () => {
    const line = 'Cloning into /Users/ada/stark-workspace/Contacts from https://repo.example/a';
    expect(redactSecrets(line)).toBe(line);
    expect(redactSecrets('user@example.com mailed a@b.c')).toBe('user@example.com mailed a@b.c');
  });
});
