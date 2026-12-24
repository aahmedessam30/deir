// A brief or a plan as the agents wrote it (markdown), drawn plainly: headings as small labels, lists and
// paragraphs. No HTML from the text is ever rendered; anything else shows as the words it is.
import type { ReactNode } from 'react';
import { ColLabel } from '../work/ui';

type Block = { kind: 'h'; text: string } | { kind: 'p'; text: string } | { kind: 'ul' | 'ol'; items: string[] };

const clean = (s: string) => s.replace(/\*\*|__|`/g, '').trim();

function blocksOf(md: string): Block[] {
  const out: Block[] = [];
  let fenced = false;
  for (const raw of md.replace(/\r\n/g, '\n').split('\n')) {
    if (/^\s*(```|~~~)/.test(raw)) {
      fenced = !fenced;
      continue;
    }
    const line = fenced ? raw : raw.trim();
    if (!line.trim()) {
      out.push({ kind: 'p', text: '' });
      continue;
    }
    const h = fenced ? null : line.match(/^#{1,6}\s+(.*)$/);
    const ul = fenced ? null : line.match(/^[-*+]\s+(.*)$/);
    const ol = fenced ? null : line.match(/^\d+[.)]\s+(.*)$/);
    const last = out[out.length - 1];
    if (h) out.push({ kind: 'h', text: clean(h[1] ?? '') });
    else if (ul || ol) {
      const kind = ul ? 'ul' : 'ol';
      const text = clean((ul ?? ol)?.[1] ?? '');
      if (last && last.kind === kind) last.items.push(text);
      else out.push({ kind, items: [text] });
    } else if (last && last.kind === 'p' && last.text) last.text += ` ${clean(line)}`;
    else out.push({ kind: 'p', text: clean(line) });
  }
  const blocks = out.filter((b) => b.kind !== 'p' || b.text);
  // The file's own title ("# Plan") is the card's already.
  return md.trimStart().startsWith('# ') && blocks[0]?.kind === 'h' ? blocks.slice(1) : blocks;
}

export function PlanText({ text }: { text: string }) {
  const nodes: ReactNode[] = blocksOf(text).map((b, i) => {
    if (b.kind === 'h') return <ColLabel key={i} className="mt-2 block">{b.text}</ColLabel>;
    if (b.kind === 'p') return <p key={i} className="m-0 max-w-[72ch] leading-[22px]">{b.text}</p>;
    const List = b.kind;
    return (
      <List key={i} className={`m-0 flex max-w-[72ch] flex-col gap-1.5 ps-5 leading-[22px] marker:text-muted ${b.kind === 'ol' ? 'list-decimal' : 'list-disc'}`}>
        {b.items.map((x, j) => (
          <li key={j}>{x}</li>
        ))}
      </List>
    );
  });
  return (
    <div dir="auto" className="flex flex-col gap-2">
      {nodes}
    </div>
  );
}
