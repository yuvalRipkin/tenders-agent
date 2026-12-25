import { selectAll, selectOne } from 'css-select';
import { isTag, type Document, type Element, type ParentNode } from 'domhandler';
import { textContent } from 'domutils';
import { parse } from 'parse5';
import { adapter } from 'parse5-htmlparser2-tree-adapter';

/** Reads a page as a browser would, also when its HTML is broken. Nothing in it is run or loaded. */
export function parseHtml(html: string): Document {
  return parse(html, { treeAdapter: adapter });
}

/** Every element inside `node` that matches the CSS selector, in page order. */
export function findAll(node: ParentNode, selector: string): Element[] {
  return selectAll(selector, node).filter(isTag);
}

export function findFirst(node: ParentNode, selector: string): Element | null {
  const found = selectOne(selector, node);
  return found && isTag(found) ? found : null;
}

/** The text of the first match, or nothing when there is none. */
export function textOfFirst(node: ParentNode, selector: string): string {
  const found = findFirst(node, selector);
  return found ? textContent(found) : '';
}
