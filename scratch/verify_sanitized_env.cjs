const fs = require('fs');
const dotenv = require('dotenv');
const parsed = dotenv.parse(fs.readFileSync('.env', 'utf8'));

const dbUrl = new URL(parsed.DATABASE_URL);
console.log('Sanitized DATABASE_URL Check:');
console.log('Protocol:', dbUrl.protocol);
console.log('Host:', dbUrl.hostname);
console.log('Port:', dbUrl.port);
console.log('Username:', dbUrl.username);
console.log('Database:', dbUrl.pathname);
console.log('Query Params:', Object.fromEntries(dbUrl.searchParams.entries()));
console.log('Password length:', dbUrl.password ? dbUrl.password.length : 0);
