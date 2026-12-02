/* global process, Buffer, setTimeout */
// A pretend Copilot language server for tests: speaks LSP over stdio.
let buffer = Buffer.alloc(0);
let signedIn = process.env.FAKE_COPILOT_SIGNED_IN === '1';
const docs = new Map();
const send = (message) => {
  const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }));
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
};
const handle = (m) => {
  const reply = (result) => send({ id: m.id, result });
  switch (m.method) {
    case 'initialize':
      if (!m.params?.initializationOptions?.editorInfo)
        return send({ id: m.id, error: { code: -32002, message: 'editorInfo not set' } });
      return reply({ capabilities: { inlineCompletionProvider: {} } });
    case 'checkStatus':
      return reply(signedIn ? { status: 'OK', user: 'tony' } : { status: 'NotSignedIn' });
    case 'signIn':
      return reply({
        status: 'PromptUserDeviceFlow',
        userCode: 'ABCD-1234',
        verificationUri: 'https://github.com/login/device',
      });
    case 'signInConfirm':
      signedIn = true;
      return setTimeout(() => reply({ status: 'OK', user: 'tony' }), 20);
    case 'signOut':
      signedIn = false;
      return reply({ status: 'NotSignedIn' });
    case 'textDocument/didOpen':
      docs.set(m.params.textDocument.uri, m.params.textDocument.text);
      return;
    case 'textDocument/didChange':
      docs.set(m.params.textDocument.uri, m.params.contentChanges[0].text);
      return;
    case 'textDocument/inlineCompletion': {
      const text = docs.get(m.params.textDocument.uri) ?? '';
      const line = text.split('\n')[m.params.position.line] ?? '';
      return reply({
        items: [
          {
            insertText: `${line}return 42;`,
            range: {
              start: { line: m.params.position.line, character: 0 },
              end: m.params.position,
            },
            command: { command: 'github.copilot.didAcceptCompletionItem', arguments: ['uuid-1'] },
          },
        ],
      });
    }
    case 'workspace/executeCommand':
      return reply(null);
    default:
      if (m.id !== undefined) reply(null);
  }
};
process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const end = buffer.indexOf('\r\n\r\n');
    if (end < 0) return;
    const length = Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, end).toString())[1]);
    if (buffer.length < end + 4 + length) return;
    const body = buffer.subarray(end + 4, end + 4 + length).toString();
    buffer = buffer.subarray(end + 4 + length);
    handle(JSON.parse(body));
  }
});
