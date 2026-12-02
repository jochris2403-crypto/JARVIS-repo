import type { Tree } from '@lezer/common';
import { parser as java } from '@lezer/java';
import { parser as js } from '@lezer/javascript';
import { parser as python } from '@lezer/python';
import { describe, expect, it } from 'vitest';
import { scriptletLines, symbolsFromText, symbolsFromTree } from './editor/symbols';

function fromTree(parse: { parse: (s: string) => Tree }, code: string) {
  const tree = parse.parse(code);
  const lineAt = (pos: number) => code.slice(0, pos).split('\n').length;
  return symbolsFromTree(tree, (a, b) => code.slice(a, b), lineAt).map(
    (s) => `${s.depth}:${s.kind}:${s.name}${s.detail}@${s.line}`,
  );
}

describe('document symbols', () => {
  it('outlines Java classes, constructors, methods and fields, not locals', () => {
    const code = [
      'public class Suit {',
      '  private int mark = 1;',
      '  public Suit(int mark) { this.mark = mark; }',
      '  public String boot(int power,',
      '                     String name) {',
      '    int local = 2;',
      '    return name;',
      '  }',
      '  enum Mode { FLIGHT }',
      '}',
    ].join('\n');
    expect(fromTree(java, code)).toEqual([
      '0:class:Suit@1',
      '1:field:mark@2',
      '1:constructor:Suit(int mark)@3',
      '1:method:boot(int power, String name)@4',
      '1:enum:Mode@9',
    ]);
  });

  it('outlines TypeScript and Python', () => {
    const ts = js.configure({ dialect: 'ts' });
    expect(
      fromTree(
        ts,
        'export class A {\n  run(x: number) {\n    const inner = () => 1;\n  }\n}\nconst go = () => 2;\ninterface I {}',
      ),
    ).toEqual(['0:class:A@1', '1:method:run(x: number)@2', '0:function:go()@6', '0:interface:I@7']);
    expect(fromTree(python, 'class A:\n  def run(self):\n    pass\ndef main():\n  pass\n')).toEqual(
      ['0:class:A@1', '1:method:run(self)@2', '0:function:main()@4'],
    );
  });

  it('finds methods declared in JSP scriptlets, and nothing in the markup', () => {
    const page = [
      '<%@ page import="java.util.*" %>',
      '<p>Click here (now) to continue</p>',
      '<%!',
      '  private String greet(String name) {',
      '    return "Hi " + name;',
      '  }',
      '%>',
      '<% String x = greet("a"); if (x != null) { %>',
      '<% } %>',
    ];
    const symbols = symbolsFromText(scriptletLines(page));
    expect(symbols.map((s) => `${s.kind}:${s.name}${s.detail}@${s.line}`)).toEqual([
      'method:greet(String name)@4',
    ]);
  });
});
