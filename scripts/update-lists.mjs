// Vendors the filter list the ad detector uses. Run: npm run update-lists
import { writeFile } from 'node:fs/promises';

const URL_ = 'https://easylist.to/easylist/easylist.txt';
const res = await fetch(URL_);
if (!res.ok) throw new Error(`${URL_} answered ${res.status}`);
const header = [
  `! Vendored copy of ${URL_}`,
  `! Downloaded ${new Date().toISOString()}`,
  '! EasyList is used here under its GPL option (GPL-3.0-or-later, alongside CC BY-SA 3.0).',
  '',
].join('\n');
await writeFile(new URL('../lists/easylist.txt', import.meta.url), header + (await res.text()));
console.log('wrote lists/easylist.txt');
