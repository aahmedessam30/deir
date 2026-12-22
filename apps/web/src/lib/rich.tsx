import { Fragment, type ReactNode } from 'react';

/**
 * A translated sentence with elements in place of its {placeholders}:
 * `rich(t('Run {command} in its folder.'), { command: <code>deir init</code> })`.
 * One string per sentence keeps the word order right in Arabic; splitting a sentence around an element does not.
 */
export function rich(text: string, nodes: Record<string, ReactNode>): ReactNode[] {
  return text.split(/(\{\w+\})/).map((part, i) => {
    const key = /^\{(\w+)\}$/.exec(part)?.[1];
    return key && key in nodes ? <Fragment key={i}>{nodes[key]}</Fragment> : part;
  });
}
