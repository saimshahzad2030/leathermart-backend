const fs = require('fs');
const path = require('path');

const envPath = path.resolve(process.cwd(), '.env');
let env = fs.readFileSync(envPath, 'utf8');
const lines = env.split(/\r?\n/);
let updated = false;

const newLines = lines.map(line => {
  if (line.startsWith('DATABASE_URL=')) {
    const rawVal = line.slice('DATABASE_URL='.length).trim();
    const unquoted = rawVal.replace(/^["']|["']$/g, '');
    const u = new URL(unquoted);
    u.searchParams.set('pgbouncer', 'true');
    u.searchParams.set('connection_limit', '5');
    u.searchParams.set('connect_timeout', '15');
    u.searchParams.set('pool_timeout', '15');
    updated = true;
    return `DATABASE_URL="${u.toString()}"`;
  }
  return line;
});

if (updated) {
  fs.writeFileSync(envPath, newLines.join('\n'), 'utf8');
  console.log('Successfully updated DATABASE_URL query parameters in .env');
} else {
  console.error('DATABASE_URL line not found');
  process.exit(1);
}
