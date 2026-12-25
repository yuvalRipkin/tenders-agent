// Turns a page saved from mr.gov.il into a test fixture: keeps only the main content, and
// drops scripts, session values, images and the contact person.
// Usage: node scripts/clean-page.ts <raw.html> <fixture.html>
import { readFileSync, writeFileSync } from 'node:fs';
import * as cheerio from 'cheerio';

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('Usage: node scripts/clean-page.ts <raw.html> <fixture.html>');

const $ = cheerio.load(readFileSync(input, 'utf8'));
$('script, style, img, form, input, button, iframe, noscript, .bid-contact-wrapper, .bid-srm-button').remove();
$('*').each((_, element) => {
  if (!('attribs' in element)) return;
  for (const name of Object.keys(element.attribs)) {
    if (!['class', 'id', 'href'].includes(name)) $(element).removeAttr(name);
  }
  // Links can carry a session id or a token after the path.
  const { href } = element.attribs;
  if (href) $(element).attr('href', href.replace(/[;?].*$/, ''));
});
$('*').contents().filter((_, node) => node.nodeType === 8).remove();

const kept = ['.search-results-top-sec', '.search-results-content-with-results', '.bids-top-sec', '.bids-body']
  .map((selector) => $.html($(selector).first()))
  .filter(Boolean)
  .join('\n')
  .replace(/[ \t]+$/gm, '')
  .replace(/\n{2,}/g, '\n');
if (!kept) throw new Error('No known content on the page');
writeFileSync(output, `<!DOCTYPE html>\n<html lang="he"><meta charset="utf-8"><body>\n${kept}\n</body></html>\n`);
