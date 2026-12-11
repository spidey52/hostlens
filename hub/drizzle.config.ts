// drizzle-kit: `npm run db:generate` writes a new migration into ./drizzle after a change to src/schema.ts.
// The hub applies the migrations itself when it starts (src/db.ts), so a deploy needs no separate step.
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './drizzle',
  dbCredentials: { url: process.env.DATABASE_URL ?? 'postgres://hostlens:hostlens@127.0.0.1:5439/hostlens' },
  strict: true,
  verbose: true,
});
