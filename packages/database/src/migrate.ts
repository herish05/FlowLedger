import fs from 'node:fs';
import path from 'node:path';
import { runMigrations } from './migrate-lib';

const envFile = path.resolve(__dirname, '../../../.env');
if (!process.env.DATABASE_OWNER_URL && fs.existsSync(envFile)) process.loadEnvFile(envFile);

const url = process.env.DATABASE_OWNER_URL;
if (!url) {
  console.error('DATABASE_OWNER_URL is required to run migrations');
  process.exit(1);
}

runMigrations(url)
  .then(() => {
    console.log('Migrations applied');
  })
  .catch((err: unknown) => {
    console.error('Migration failed:', err);
    process.exit(1);
  });
