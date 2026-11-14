import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { renderApiCatalog, renderEventsCatalog } from '../docs.js';

// docs/*.md are generated from the code catalogs. Regenerate with:
//   UPDATE_CATALOG_DOCS=1 pnpm --filter @naqsh/contracts test
const docs = join(process.cwd(), '..', '..', 'docs');
const update = process.env['UPDATE_CATALOG_DOCS'] === '1';

describe.each([
  ['api-catalog.md', renderApiCatalog],
  ['events-catalog.md', renderEventsCatalog],
])('docs/%s', (file, render) => {
  it('matches the code catalog', () => {
    const path = join(docs, file);
    const expected = render();
    if (update) writeFileSync(path, expected, 'utf8');
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, 'utf8').replace(/\r\n/g, '\n')).toBe(expected);
  });
});
