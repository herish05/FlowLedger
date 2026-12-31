// Merge translations into hi.ts and pa.ts: node scripts/i18n-add.mjs file.json   ({ "English": ["हिन्दी", "ਪੰਜਾਬੀ"] })
import fs from 'node:fs';
const add = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
['hi', 'pa'].forEach((lang, i) => {
  const url = new URL(`../src/lib/i18n/${lang}.ts`, import.meta.url);
  const src = fs.readFileSync(url, 'utf8');
  const re = /^ {2}("(?:[^"\\]|\\.)*"): ("(?:[^"\\]|\\.)*"),$/gm;
  const all = new Map([...src.matchAll(re)].map((m) => [JSON.parse(m[1]), JSON.parse(m[2])]));
  for (const [k, v] of Object.entries(add)) {
    const holes = (s) => [...s.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort().join();
    if (holes(k) !== holes(v[i])) throw new Error(`${lang}: placeholders differ in ${k}`);
    all.set(k, v[i]);
  }
  const start = src.search(re);
  const end = src.lastIndexOf('};');
  const body = [...all].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},\n`).join('');
  fs.writeFileSync(url, src.slice(0, start) + body + src.slice(end));
});
