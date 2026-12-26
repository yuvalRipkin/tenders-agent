// These tests fail CI when a file in src/ imports from a layer above its own. DESIGN.md explains the layers.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/** From the bottom up. Folders on the same line do not import from each other. */
const LAYERS = [
  ['log.ts', 'text.ts', 'israel-time.ts', 'profile.ts', 'company.ts'],
  ['tender'],
  ['source', 'store'],
  ['models'],
  ['graph'],
  ['daily', 'chat', 'eval', 'mcp', 'triage', 'langsmith'],
  ['telegram', 'web'],
  ['cli'],
];

const files = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'));
const partOf = (file: string) => file.split(path.sep)[0]!;
const layerOf = (part: string) => LAYERS.findIndex((parts) => parts.includes(part));
const imports = files.flatMap((file) =>
  [...readFileSync(path.join('src', file), 'utf8').matchAll(/from '(\.[^']+)'/g)].map((m) => ({
    file, target: path.join(path.dirname(file), m[1]!),
  })),
);

describe('the layers of src/', () => {
  it('name every folder and file at the top', () => {
    expect([...new Set(files.map(partOf))].filter((part) => layerOf(part) === -1)).toEqual([]);
  });

  it('import only downwards, also for types', () => {
    const wrong = imports.filter(({ file, target }) => {
      const [from, to] = [partOf(file), partOf(target)];
      return from !== to && layerOf(to) >= layerOf(from);
    });
    expect(imports.length).toBeGreaterThan(100);
    expect(wrong.map(({ file, target }) => `${file} imports ${target}`)).toEqual([]);
  });

  it('have no circle inside a folder', () => {
    const done = new Set<string>();
    const visit = (file: string, way: string[]) => {
      if (way.includes(file)) throw new Error(`A circle of imports: ${[...way.slice(way.indexOf(file)), file].join(' > ')}`);
      if (done.has(file)) return;
      imports.filter((i) => i.file === file).forEach(({ target }) => visit(target, [...way, file]));
      done.add(file);
    };
    expect(() => files.forEach((file) => visit(file, []))).not.toThrow();
  });
});
