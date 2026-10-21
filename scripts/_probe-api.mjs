import fs from 'node:fs';
const raw = fs.readFileSync(process.argv[2], 'utf8');
const m = raw.match(/eyJ[A-Za-z0-9_.\-]{20,}|[A-Za-z0-9_\-]{32,}/);
const tok = m ? m[0] : null;
console.log('tokenFound', !!tok, 'len', tok ? tok.length : 0);
const ac = new AbortController();
const t = setTimeout(() => ac.abort(), 8000);
try {
  const res = await fetch('https://api.cnb.cool/user/repos?page=1&page_size=200', { headers: { Authorization: 'Bearer ' + tok, Accept: 'application/json' }, signal: ac.signal });
  const body = await res.text();
  console.log('status', res.status, 'bytes', body.length);
  try { const j = JSON.parse(body); console.log('items', Array.isArray(j) ? j.length : (j.items ? j.items.length : Object.keys(j).slice(0,5))); } catch { console.log('body head', body.slice(0, 120)); }
} catch (e) { console.log('fetchErr', e.name, String(e.message).slice(0, 120)); } finally { clearTimeout(t); }
