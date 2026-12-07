/**
 * The part of VS Code's `when` clauses that Zoho Services' menus use:
 * `view == id`, `viewItem == "value"`, `viewItem =~ /regex/`, `!`, `&&`, `||`, parentheses.
 */
export function evaluateWhen(
  when: string | undefined,
  context: Record<string, string | undefined>,
): boolean {
  if (!when || !when.trim()) return true;
  try {
    return orExpr(new Reader(when), context);
  } catch {
    return false;
  }
}

class Reader {
  i = 0;
  constructor(readonly s: string) {}
  skip() {
    while (this.i < this.s.length && /\s/.test(this.s[this.i]!)) this.i++;
  }
  eat(token: string): boolean {
    this.skip();
    if (this.s.startsWith(token, this.i)) {
      this.i += token.length;
      return true;
    }
    return false;
  }
  word(): string {
    this.skip();
    const m = /^[A-Za-z_][\w.:-]*/.exec(this.s.slice(this.i));
    if (!m) throw new Error('Expected a name');
    this.i += m[0].length;
    return m[0];
  }
  value(): string {
    this.skip();
    const q = this.s[this.i];
    if (q === '"' || q === "'") {
      const end = this.s.indexOf(q, this.i + 1);
      if (end < 0) throw new Error('Unclosed string');
      const v = this.s.slice(this.i + 1, end);
      this.i = end + 1;
      return v;
    }
    const m = /^[^\s()&|]+/.exec(this.s.slice(this.i));
    if (!m) throw new Error('Expected a value');
    this.i += m[0].length;
    return m[0];
  }
  regex(): RegExp {
    this.skip();
    if (this.s[this.i] !== '/') throw new Error('Expected a regex');
    let j = this.i + 1;
    while (j < this.s.length && this.s[j] !== '/') j += this.s[j] === '\\' ? 2 : 1;
    const body = this.s.slice(this.i + 1, j);
    const flags = /^[gimsuy]*/.exec(this.s.slice(j + 1))?.[0] ?? '';
    this.i = j + 1 + flags.length;
    return new RegExp(body, flags.replace('g', ''));
  }
}

type Ctx = Record<string, string | undefined>;

function orExpr(r: Reader, c: Ctx): boolean {
  let v = andExpr(r, c);
  while (r.eat('||')) v = andExpr(r, c) || v;
  return v;
}

function andExpr(r: Reader, c: Ctx): boolean {
  let v = unary(r, c);
  while (r.eat('&&')) v = unary(r, c) && v;
  return v;
}

function unary(r: Reader, c: Ctx): boolean {
  if (r.eat('!')) return !unary(r, c);
  if (r.eat('(')) {
    const v = orExpr(r, c);
    r.eat(')');
    return v;
  }
  const name = r.word();
  if (name === 'true') return true;
  if (name === 'false') return false;
  const actual = c[name];
  if (r.eat('==')) return actual === r.value();
  if (r.eat('!=')) return actual !== r.value();
  if (r.eat('=~')) return actual !== undefined && r.regex().test(actual);
  return Boolean(actual);
}
