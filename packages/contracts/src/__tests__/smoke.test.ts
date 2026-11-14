import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('@naqsh/contracts workspace wiring', () => {
  it('loads its public entry point', async () => {
    const entry: unknown = await import('../index.js');
    expect(entry).toBeDefined();
  });

  it('is a private ESM workspace package exposing src/index.ts', () => {
    const manifest = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as {
      name: string;
      private: boolean;
      type: string;
      exports: Record<string, string>;
    };
    expect(manifest.name).toBe('@naqsh/contracts');
    expect(manifest.private).toBe(true);
    expect(manifest.type).toBe('module');
    expect(manifest.exports['.']).toBe('./src/index.ts');
  });
});
