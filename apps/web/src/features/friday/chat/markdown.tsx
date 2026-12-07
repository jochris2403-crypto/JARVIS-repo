import type { ReactNode } from 'react';

/**
 * A small Markdown renderer for chat replies: paragraphs, headings, lists, fenced
 * code, inline code, bold, italics and links. It builds React elements (no HTML
 * strings), so a reply cannot inject markup.
 */
export function Markdown({ text, headings = false }: { text: string; headings?: boolean }) {
  return <div className="flex flex-col gap-2">{blocks(text, headings)}</div>;
}

/** `headings`: real h1–h4 elements (a document preview); chat keeps them as bold lines. */
function blocks(text: string, headings: boolean): ReactNode[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const fence = /^\s*(```|~~~)\s*([\w+#.-]*)/.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trimStart().startsWith(fence[1]!))
        body.push(lines[i++]!);
      i++;
      out.push(
        <pre
          key={out.length}
          className="overflow-x-auto rounded-md border border-border bg-bg p-2 font-mono text-[0.75rem] leading-relaxed text-fg"
          data-lang={fence[2] || undefined}
        >
          <code>{body.join('\n')}</code>
        </pre>,
      );
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const Tag = headings ? (`h${heading[1]!.length}` as 'h1' | 'h2' | 'h3' | 'h4') : 'p';
      out.push(
        <Tag key={out.length} className="font-semibold text-fg">
          {inline(heading[2]!)}
        </Tag>,
      );
      i++;
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]/.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*([-*+]|\d+[.)])\s+/, ''));
        i++;
        // A wrapped continuation line belongs to the item above.
        while (
          i < lines.length &&
          /^\s{2,}\S/.test(lines[i]!) &&
          !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i]!)
        ) {
          items[items.length - 1] += ` ${lines[i]!.trim()}`;
          i++;
        }
      }
      const List = ordered ? 'ol' : 'ul';
      out.push(
        <List key={out.length} className={ordered ? 'list-decimal pl-5' : 'list-disc pl-5'}>
          {items.map((item, n) => (
            <li key={n}>{inline(item)}</li>
          ))}
        </List>,
      );
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() &&
      !/^\s*(```|~~~|#{1,4}\s|([-*+]|\d+[.)])\s+)/.test(lines[i]!)
    ) {
      para.push(lines[i++]!);
    }
    out.push(
      <p key={out.length} className="break-words whitespace-pre-wrap">
        {inline(para.join('\n'))}
      </p>,
    );
  }
  return out;
}

const INLINE =
  /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\[[^\]\n]+\]\(https?:\/\/[^)\s]+\))|(\*[^*\n]+\*|_[^_\n]+_)/g;

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const at = m.index;
    if (at > last) out.push(text.slice(last, at));
    const token = m[0];
    const key = out.length;
    if (m[1]) {
      out.push(
        <code key={key} className="rounded-sm bg-bg px-1 py-px font-mono text-[0.85em] text-fg">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (m[2]) {
      out.push(
        <strong key={key} className="font-semibold text-fg">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (m[3]) {
      const [, label, href] = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token)!;
      out.push(
        <a
          key={key}
          href={href}
          target="_blank"
          rel="noreferrer noopener"
          className="text-accent underline-offset-2 hover:underline"
        >
          {label}
        </a>,
      );
    } else {
      out.push(<em key={key}>{token.slice(1, -1)}</em>);
    }
    last = at + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
