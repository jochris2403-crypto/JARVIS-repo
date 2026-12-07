import { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { documentSymbols } from './editor/symbols';

/** Symbol names for `code` as the editor would see it in a file called `name`. */
async function outline(name: string, code: string) {
  const desc = LanguageDescription.matchFilename(languages, name);
  const support = desc ? await desc.load() : null;
  const state = EditorState.create({ doc: code, extensions: support ? [support] : [] });
  return documentSymbols(state, name).map((s) => `${s.kind}:${s.name}`);
}

describe('outline (⌘O) per file type', () => {
  it('JavaScript: functions, object members, prototype and exports', async () => {
    const code = [
      'function plain(a) {}',
      'var Utils = {',
      '  init: function (x) {},',
      '  short(y) {},',
      '};',
      'Foo.prototype.bar = function () {};',
      'module.exports.baz = () => {};',
      '$.ajax({ success: function () {} });',
      'const C = class {};',
    ].join('\n');
    const expected = [
      'function:plain',
      'object:Utils',
      'method:init',
      'method:short',
      'method:Foo.prototype.bar',
      'method:module.exports.baz',
      'class:C',
    ];
    expect(await outline('app.js', code)).toEqual(expected);
    expect(await outline('app.mjs', code)).toEqual(expected);
    expect(await outline('App.jsx', code)).toEqual(expected);
  });

  it('TypeScript and TSX', async () => {
    const code =
      'export class A {\n  run(x: number) {}\n}\nexport const go = () => 1;\ninterface I {}\ntype T = string;\nenum E { X }';
    const expected = ['class:A', 'method:run', 'function:go', 'interface:I', 'type:T', 'enum:E'];
    expect(await outline('a.ts', code)).toEqual(expected);
    expect(await outline('a.tsx', code)).toEqual(expected);
  });

  it('a large JavaScript file is outlined to the end', async () => {
    const body = Array.from({ length: 20_000 }, (_, i) => `function f${i}(a) { return a + ${i}; }`);
    const symbols = await outline('big.js', body.join('\n'));
    expect(symbols).toHaveLength(20_000);
    expect(symbols.at(-1)).toBe('function:f19999');
  });

  it('Java, Python, Go, Rust, C++, PHP', async () => {
    expect(await outline('A.java', 'class A { void run() {} }')).toEqual(['class:A', 'method:run']);
    expect(await outline('a.py', 'class A:\n  def run(self):\n    pass\n')).toEqual([
      'class:A',
      'method:run',
    ]);
    expect(await outline('a.go', 'package a\nfunc Run() {}\ntype T struct{}')).toEqual([
      'function:Run',
      'type:T',
    ]);
    expect(await outline('a.rs', 'struct S;\nimpl S { fn run(&self) {} }\nfn main() {}')).toEqual([
      'class:S',
      'class:S',
      'method:run',
      'function:main',
    ]);
    expect(await outline('a.cpp', 'class K { void m(); };\nint main() { return 0; }')).toEqual([
      'class:K',
      'method:m',
      'function:main',
    ]);
    expect(await outline('a.php', '<?php\nclass K { function m() {} }\nfunction f() {}')).toEqual([
      'class:K',
      'method:m',
      'function:f',
    ]);
  });

  it('CSS rules and Markdown headings', async () => {
    expect(await outline('a.css', '.btn { color: red }\n@media (x) { #id a { top: 0 } }')).toEqual([
      'rule:.btn',
      'rule:#id a',
    ]);
    expect(await outline('a.md', '# Title\n## Part')).toEqual(['heading:Title', 'heading:Part']);
  });

  it('languages without a full grammar fall back to the text outline', async () => {
    expect(
      await outline('a.kt', 'data class P(val x: Int)\nfun main(args: Array<String>) {}'),
    ).toEqual(['class:P', 'function:main']);
    expect(await outline('A.cs', 'public class A {\n  public void Run(int x) {\n  }\n}')).toEqual([
      'class:A',
      'method:Run',
    ]);
    expect(
      await outline(
        'a.rb',
        'module M\n  class K\n    def self.make\n    end\n    def run!\n    end\n  end\nend',
      ),
    ).toEqual(['class:M', 'class:K', 'function:self.make', 'function:run!']);
    expect(await outline('a.swift', 'struct S {\n  func go() {}\n}')).toEqual([
      'class:S',
      'function:go',
    ]);
    expect(await outline('a.sh', 'build() {\n  echo\n}\nfunction clean {\n}')).toEqual(
      expect.arrayContaining(['function:build']),
    );
    expect(await outline('a.lua', 'local function helper(x)\nend')).toEqual(['function:helper']);
    expect(
      await outline('s.sql', 'CREATE TABLE users (id int);\nCREATE OR REPLACE VIEW v AS SELECT 1;'),
    ).toEqual(['class:users', 'class:v']);
  });
});
