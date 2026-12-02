import fs from 'fs';
import dotenv from 'dotenv';

const rawFile = fs.readFileSync('.env', 'utf8');
const parsed = dotenv.parse(rawFile);

const dotenvUrl = parsed.DATABASE_URL || '';
const procUrl = process.env.DATABASE_URL || '';

console.log('Dotenv parsed length:', dotenvUrl.length);
console.log('Process.env length:', procUrl.length);
if (procUrl && dotenvUrl) {
  console.log('Are strings identical?', procUrl === dotenvUrl);
  if (procUrl !== dotenvUrl) {
    console.log('Difference found!');
    for (let i = 0; i < Math.max(procUrl.length, dotenvUrl.length); i++) {
      if (procUrl[i] !== dotenvUrl[i]) {
        console.log(`Mismatch at index ${i}: proc='${procUrl[i]}' (${procUrl.charCodeAt(i)}) vs dotenv='${dotenvUrl[i]}' (${dotenvUrl.charCodeAt(i)})`);
        break;
      }
    }
  }
}
