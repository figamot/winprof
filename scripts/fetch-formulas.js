/**
 * Fetch all cat.formulas from MDM brusnika-prod and update local DB.
 * Uses direct CouchDB _find to get full formula texts.
 */
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const BASE = 'https://brusnika.oknosoft.ru:2227';
const DB_PATH = 'data/oknaprofi.db';

// Auth - try to get session cookie first
async function auth() {
  // Try basic auth with known credentials from MCP config
  const creds = Buffer.from('AIagent:').toString('base64');
  
  // First try login
  const loginRes = await fetch(`${BASE}/auth/couchdb`, {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${creds}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({})
  });
  
  if (!loginRes.ok) {
    console.error('Login failed:', loginRes.status);
    return null;
  }
  
  const cookies = loginRes.headers.getSetCookie?.() || [];
  const sessionCookie = cookies.find(c => c.startsWith('AuthSession='));
  return sessionCookie ? sessionCookie.split(';')[0] : null;
}

async function fetchAllFormulas(cookie) {
  const headers = {
    'Content-Type': 'application/json',
    ...(cookie ? { 'Cookie': cookie } : {})
  };
  
  // Use Mango _find to get all cat.formulas with formula field
  // The database is wb_27_ram (for common catalogs) or wb_27_doc
  // cat.formulas is in "other" partition per the find result
  
  const allDocs = [];
  let skip = 0;
  const limit = 100;
  
  // Try both possible DB names
  const dbNames = ['wb_27_ram', 'wb_27_doc'];
  
  for (const dbName of dbNames) {
    console.log(`Trying database: ${dbName}`);
    
    while (true) {
      const query = {
        selector: {
          class_name: 'cat.formulas'
        },
        fields: ['ref', 'name', 'formula', 'condition_formula', 'template'],
        limit: limit,
        skip: skip
      };
      
      const res = await fetch(`${BASE}/couchdb/${dbName}/_find`, {
        method: 'POST',
        headers,
        body: JSON.stringify(query)
      });
      
      if (!res.ok) {
        console.log(`  DB ${dbName} not accessible (${res.status}), trying next...`);
        break;
      }
      
      const data = await res.json();
      const docs = data.docs || [];
      
      if (docs.length === 0) break;
      
      allDocs.push(...docs);
      console.log(`  Fetched ${docs.length} docs (total: ${allDocs.length})`);
      
      if (docs.length < limit) break;
      skip += limit;
    }
    
    if (allDocs.length > 0) {
      console.log(`Found ${allDocs.length} formulas in ${dbName}`);
      break;
    }
  }
  
  return allDocs;
}

async function main() {
  console.log('=== Fetching formulas from MDM ===');
  
  const cookie = await auth();
  if (!cookie) {
    console.error('Failed to authenticate');
    process.exit(1);
  }
  console.log('Authenticated successfully');
  
  const formulas = await fetchAllFormulas(cookie);
  console.log(`Total formulas fetched: ${formulas.length}`);
  
  if (formulas.length === 0) {
    console.error('No formulas found!');
    process.exit(1);
  }
  
  // Update local DB
  console.log('\n=== Updating local database ===');
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA foreign_keys = ON');
  
  let updated = 0;
  let skipped = 0;
  let errors = 0;
  
  const stmt = db.prepare('UPDATE cat_formulas SET formula = ?, condition_formula = ? WHERE ref = ?');
  
  db.exec('BEGIN');
  try {
    for (const f of formulas) {
      if (!f.ref) continue;
      
      const formula = f.formula || null;
      const condFormula = f.condition_formula != null 
        ? (typeof f.condition_formula === 'string' ? f.condition_formula : JSON.stringify(f.condition_formula))
        : null;
      
      try {
        const result = stmt.run(formula, condFormula, f.ref);
        if (result.changes > 0) {
          updated++;
        } else {
          skipped++;
        }
      } catch (e) {
        errors++;
        console.error(`Error updating ${f.ref}: ${e.message}`);
      }
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  
  db.close();
  
  console.log(`\n=== Results ===`);
  console.log(`Updated: ${updated}`);
  console.log(`Skipped (no matching row): ${skipped}`);
  console.log(`Errors: ${errors}`);
  console.log(`Total processed: ${formulas.length}`);
}

main().catch(e => {
  console.error('Fatal:', e);
  process.exit(1);
});
