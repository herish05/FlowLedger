import fs from 'node:fs';
import path from 'node:path';
import { buildOpenApi } from '../modules/openapi/openapi';

const out = path.resolve(__dirname, '../../../../docs/api/openapi.json');
fs.writeFileSync(out, `${JSON.stringify(buildOpenApi(), null, 2)}\n`);
console.log(`Wrote ${out}`);
