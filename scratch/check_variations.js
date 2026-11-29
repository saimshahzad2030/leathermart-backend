import fs from 'fs';

const csvPath = 'data/wc-product-export-29-11-2026-1795966761643.csv';
const raw = fs.readFileSync(csvPath, 'utf8');

function parseCSV(text) {
  const rows = [];
  let currentRow = [];
  let currentField = '';
  let insideQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const nextChar = text[i + 1];
    if (char === '"') {
      if (insideQuotes && nextChar === '"') {
        currentField += '"';
        i++;
      } else {
        insideQuotes = !insideQuotes;
      }
    } else if (char === ',' && !insideQuotes) {
      currentRow.push(currentField);
      currentField = '';
    } else if ((char === '\r' || char === '\n') && !insideQuotes) {
      if (char === '\r' && nextChar === '\n') i++;
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += char;
    }
  }
  if (currentField || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }
  return rows;
}

const rows = parseCSV(raw);
const headers = rows[0];
const colIdx = {};
headers.forEach((h, i) => (colIdx[h.trim()] = i));

const vars = rows.slice(1).filter(r => r[colIdx['Type']] === 'variation');

console.log('Total variations:', vars.length);
for (const v of vars) {
  const name = v[colIdx['Name']];
  const a1Name = v[colIdx['Attribute 1 name']];
  const a1Val = v[colIdx['Attribute 1 value(s)']];
  const a2Name = v[colIdx['Attribute 2 name']];
  const a2Val = v[colIdx['Attribute 2 value(s)']];
  const parentId = v[colIdx['Parent']];
  
  if (!a1Val || !a2Val) {
    console.log(`Variation without both attrs: ID ${v[colIdx['ID']]}, Parent: ${parentId}, Name: "${name}", A1: [${a1Name}=${a1Val}], A2: [${a2Name}=${a2Val}]`);
  }
}
