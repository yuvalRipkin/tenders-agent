// Turns a page saved from mr.gov.il into a test fixture: keeps only the main content, and
// drops scripts, session values, images and the contact person.
// Usage: node scripts/clean-page.ts <raw.html> <fixture.html>
import { readFileSync, writeFileSync } from 'node:fs';
import { isComment } from 'domhandler';
import { removeElement } from 'domutils';
import { serializeOuter } from 'parse5';
import { adapter } from 'parse5-htmlparser2-tree-adapter';
import { findAll, findFirst, parseHtml } from '../src/source/html.ts';

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('Usage: node scripts/clean-page.ts <raw.html> <fixture.html>');

const page = parseHtml(readFileSync(input, 'utf8'));
// Searches do not look inside a template, so it cannot be cleaned.
const dropped = 'template, script, style, img, form, input, button, iframe, noscript, .bid-contact-wrapper, .bid-srm-button';
for (const element of findAll(page, dropped)) removeElement(element);
for (const element of findAll(page, '*')) {
  for (const name of Object.keys(element.attribs)) {
    if (!['class', 'id', 'href'].includes(name)) delete element.attribs[name];
  }
  // Links can carry a session id or a token after the path, or be a contact detail themselves.
  const { href } = element.attribs;
  if (href && /^\s*(mailto|tel):/i.test(href)) delete element.attribs['href'];
  else if (href) element.attribs['href'] = href.replace(/[;?#].*$/, '');
  for (const child of element.children.filter(isComment)) removeElement(child);
}

const kept = ['.search-results-top-sec', '.search-results-content-with-results', '.bids-top-sec', '.bids-body']
  .map((selector) => findFirst(page, selector))
  .map((element) => (element ? serializeOuter(element, { treeAdapter: adapter }) : ''))
  .filter(Boolean)
  .join('\n')
  .replace(/[ \t]+$/gm, '')
  .replace(/\n{2,}/g, '\n');
if (!kept) throw new Error('No known content on the page');
writeFileSync(output, `<!DOCTYPE html>\n<html lang="he"><meta charset="utf-8"><body>\n${kept}\n</body></html>\n`);
