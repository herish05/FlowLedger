// Lists phrases that hi.ts or pa.ts do not translate yet, and translations no page uses any more.
import fs from 'node:fs';
const read = (f) => fs.readFileSync(new URL(`../src/lib/i18n/${f}.ts`, import.meta.url), 'utf8');
const keys = (src, re) => new Set([...src.matchAll(re)].map((m) => JSON.parse(m[1])));
const en = keys(read('en'), /^ {2}("(?:[^"\\]|\\.)*"),$/gm);
let bad = 0;
for (const lang of ['hi', 'pa']) {
  const have = keys(read(lang), /^ {2}("(?:[^"\\]|\\.)*"):/gm);
  const missing = [...en].filter((k) => !have.has(k));
  const unused = [...have].filter((k) => !en.has(k));
  bad += missing.length;
  console.log(`${lang}: ${missing.length} missing, ${unused.length} unused`);
  for (const k of missing) console.log(`  missing ${JSON.stringify(k)}`);
  for (const k of unused) console.log(`  unused  ${JSON.stringify(k)}`);
}
process.exit(bad ? 1 : 0);
