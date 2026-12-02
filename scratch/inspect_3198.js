import fs from 'fs';

const csvPath = 'data/wc-product-export-29-11-2026-1795966761643.csv';
const raw = fs.readFileSync(csvPath, 'utf8');
const lines = raw.split('\n');

for (const line of lines) {
  if (line.includes('id:3198') || line.includes('id:3232')) {
    console.log(line);
  }
}
