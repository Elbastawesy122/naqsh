// Prisma CLI configuration (owned by F1).
// DATABASE_URL is read from the environment only (never from a committed file). Commands that don't
// touch a database (generate, validate, format) work without it.
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env['DATABASE_URL'] ?? '' },
});
