import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

it('leaves no contact detail or session value in a saved page', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'clean-'));
  try {
    const [raw, saved] = [path.join(dir, 'raw.html'), path.join(dir, 'saved.html')];
    const secrets = `<!--SECRET--><script>SECRET</script><div class="bid-contact-wrapper">SECRET</div>
      <a href="/p/1;jsessionid=SECRET">1</a><a href="/p/2?t=SECRET">2</a><a href="/p/3#SECRET">3</a>
      <a href="mailto:SECRET@example.com">4</a><a href="tel:SECRET">5</a><b data-token="SECRET">6</b>`;
    writeFileSync(raw, `<div class="bids-body">${secrets}<template>${secrets}</template></div>`);
    execFileSync(process.execPath, ['scripts/clean-page.ts', raw, saved]);
    const html = readFileSync(saved, 'utf8');
    expect(html).not.toContain('SECRET');
    expect(html).toContain('<a href="/p/1">1</a><a href="/p/2">2</a><a href="/p/3">3</a>');
  } finally {
    rmSync(dir, { recursive: true });
  }
});
