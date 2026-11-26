import path from 'node:path';
import fs from 'node:fs';
import { createApp } from './bootstrap';
import { loadConfig } from './common/config';

// Load the monorepo .env for local development (real deployments inject env vars).
const envFile = path.resolve(__dirname, '../../../.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

async function main() {
  const config = loadConfig();
  const app = await createApp(config);
  await app.listen(config.API_PORT);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
