// Draws a converted DOCX as plain React elements. Nothing from the document is ever turned into an HTML string or
// given to the DOM as markup: text goes in as text, picture sources are `data:` URIs the converter built from sniffed
// PNG/JPEG/GIF/WebP bytes, and links are shown but not activatable (the reader never navigates to a document-supplied address).
import { Fragment, type ReactNode } from 'react';
import type { DocxBlock, DocxRun, DocxTextBlock } from '@nocturne/domain';

function runEl(r: DocxRun, i: number): ReactNode {
  let el: ReactNode = r.text;
  if (r.bold) el = <strong>{el}</strong>;
  if (r.italic) el = <em>{el}</em>;
  if (r.underline) el = <u>{el}</u>;
  if (r.strike) el = <s>{el}</s>;
  if (r.sup) el = <sup>{el}</sup>;
  if (r.sub) el = <sub>{el}</sub>;
  if (r.href) el = <span className="docx-link" title={`${r.href} (links are not opened from the reader)`}>{el}</span>;
  return <Fragment key={i}>{el}</Fragment>;
}
const runs = (b: DocxTextBlock): ReactNode => b.runs.map(runEl);

interface ListNode { block: DocxTextBlock; nested: ListTree[] }
interface ListTree { ordered: boolean; items: ListNode[] }

/** Nests a run of consecutive list-item blocks by their level. */
function listTrees(items: DocxTextBlock[]): ListTree[] {
  const roots: ListTree[] = [];
  const stack: { level: number; tree: ListTree }[] = [];
  for (const it of items) {
    const ordered = !!it.ordered;
    while (stack.length && stack[stack.length - 1]!.level > it.level) stack.pop();
    let top = stack[stack.length - 1];
    if (top && top.level === it.level && top.tree.ordered !== ordered) { stack.pop(); top = stack[stack.length - 1]; }
    if (!top || top.level < it.level) {
      const tree: ListTree = { ordered, items: [] };
      const parent = top?.tree.items[top.tree.items.length - 1];
      if (parent) parent.nested.push(tree);
      else roots.push(tree);
      top = { level: it.level, tree };
      stack.push(top);
    }
    top.tree.items.push({ block: it, nested: [] });
  }
  return roots;
}

function ListView({ tree }: { tree: ListTree }): ReactNode {
  const Tag = tree.ordered ? 'ol' : 'ul';
  return (
    <Tag>
      {tree.items.map((n) => (
        <li key={n.block.id} data-block-id={n.block.id} data-kind="listItem">
          {runs(n.block)}
          {n.nested.map((t, i) => <ListView key={i} tree={t} />)}
        </li>
      ))}
    </Tag>
  );
}
export function DocxBlocks({ blocks }: { blocks: readonly DocxBlock[] }): ReactNode {
  const out: ReactNode[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!;
    if (b.type === 'listItem') {
      const run: DocxTextBlock[] = [b];
      while (blocks[i + 1]?.type === 'listItem') run.push(blocks[++i] as DocxTextBlock);
      listTrees(run).forEach((t, k) => out.push(<ListView key={`${b.id}-${k}`} tree={t} />));
    } else if (b.type === 'heading') {
      const H = `h${Math.min(6, b.level + 1)}` as 'h2';
      out.push(<H key={b.id} data-block-id={b.id} data-kind="heading">{runs(b)}</H>);
    } else if (b.type === 'paragraph') {
      out.push(<p key={b.id} data-block-id={b.id} data-kind="paragraph">{runs(b)}</p>);
    } else if (b.type === 'image') {
      out.push(
        <figure key={b.id} data-block-id={b.id} data-kind="image" className={b.dataUri ? 'docx-figure' : 'docx-figure docx-figure-missing'}>
          {b.dataUri ? <img src={b.dataUri} alt={b.alt} /> : <p className="docx-placeholder" role="note">[Picture not shown{b.alt ? `: ${b.alt}` : ''}] {b.problem}</p>}
          {b.dataUri && b.alt && <figcaption>{b.alt}</figcaption>}
        </figure>
      );
    } else if (b.type === 'table') {
      out.push(
        <table key={b.id} data-block-id={b.id} data-kind="table">
          <tbody>
            {b.rows.map((r, ri) => (
              <tr key={ri}>
                {r.cells.map((c, ci) => {
                  const Cell = c.header ? 'th' : 'td';
                  return <Cell key={ci} colSpan={c.colSpan}><DocxBlocks blocks={c.blocks} /></Cell>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      );
    }
  }
  return <>{out}</>;
}
