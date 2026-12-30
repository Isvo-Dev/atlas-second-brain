import { renameSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';
import { findLeaks } from './findLeaks.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));

console.log(`Running frontend post build script...`)
const leaks = findLeaks(path.resolve(__dirname, '../dist'), process.env);
if (leaks.length) {
  for (const { name, file } of leaks) console.error(`Secret in the build: ${name} is inside ${file}`);
  console.error('Build stopped. Do not share or run these files.');
  process.exit(1);
}
renameSync(path.resolve(__dirname, '../dist/index.html'), path.resolve(__dirname, '../dist/_index.html'));
console.log(`index.html renamed to _index.html so SSR of the index page can be assumed.`);