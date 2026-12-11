// Looks for anything that looks like a real key, password or private key in the repository, and for the
// old placeholder callback address. Run in the build before any installer is made.
//
//   node .github/tests/secret-scan.cjs [folder ...]      (default: the repository, using git's list of files)
//
// LABEL: this is a pattern check. It cannot prove there is no secret anywhere, but it stops the usual
// mistakes: a Consumer key/secret, Passkey, KRA key, token or private key pasted into a file.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..', '..');
// Public values that are meant to be public (Safaricom publishes the Sandbox passkey in its documentation).
const PUBLIC_VALUES = new Set(['bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919']);
const SKIP_EXT = new Set(['.zip', '.png', '.jpg', '.jpeg', '.gif', '.ico', '.exe', '.pdf', '.woff', '.woff2', '.ttf', '.xlsx', '.gz', '.bak']);
const rules = [
  { name: 'a private key block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'a key, secret, passkey or token with a long value written next to its name', re: /\b(consumer[_ ]?(?:key|secret)|pass[_ ]?key|cmc[_ ]?key|client[_ ]?secret|api[_ ]?key|poll[_ ]?token|path[_ ]?token|secret|password)\b["']?\s*[:=]\s*["'`]([A-Za-z0-9+\/=_\-]{24,})["'`]/i, value: 2 },
  { name: 'an Authorization header with a real-looking value', re: /Authorization["']?\s*[:=]\s*["'`](?:Basic|Bearer)\s+([A-Za-z0-9+\/=_\-]{20,})["'`]/, value: 1 },
  { name: 'the old placeholder callback address that was removed on purpose', re: /callback\.invalid/ },
  { name: 'a GitHub token', re: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/ },
];
// Test files that deliberately contain fake values, and docs that name the old placeholder, are listed here with the reason.
const ALLOW = [
  { file: /\.github\/tests\//, why: 'tests use fake keys on purpose and check that they never leak' },
  { file: /\.github\/tests\/secret-scan\.cjs$/, why: 'this file names the patterns' },
  { file: /\.github\/patches\/mpesa\/mpesa\.js$/, why: 'mentions the old placeholder in a comment about the migration', only: 'the old placeholder callback address that was removed on purpose' },
];

function files() {
  const args = process.argv.slice(2);
  if (args.length) {
    const out = [];
    const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (!['node_modules', '.git', 'target'].includes(e.name)) walk(p); } else out.push(p); } };
    args.forEach(a => walk(path.resolve(a)));
    return out;
  }
  return execFileSync('git', ['ls-files', '-z'], { cwd: root }).toString().split('\0').filter(Boolean).map(f => path.join(root, f));
}

let found = 0, scanned = 0;
for (const file of files()) {
  if (SKIP_EXT.has(path.extname(file).toLowerCase())) continue;
  let text; try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
  if (text.length > 30_000_000) continue;
  scanned++;
  const rel = path.relative(root, file).replace(/\\/g, '/');
  for (const rule of rules) {
    const re = new RegExp(rule.re.source, rule.re.flags.includes('g') ? rule.re.flags : rule.re.flags + 'g');
    let m;
    while ((m = re.exec(text))) {
      const value = rule.value ? m[rule.value] : m[0];
      if (PUBLIC_VALUES.has(value)) continue;
      if (/^(x+|\.+|\*+|your[-_a-z]*|<.*>|\{\{.*\}\}|example.*)$/i.test(value)) continue;
      if (ALLOW.some(a => a.file.test(rel) && (!a.only || a.only === rule.name))) continue;
      const line = text.slice(0, m.index).split('\n').length;
      console.log(`FOUND ${rule.name}: ${rel}:${line}`);
      found++;
    }
  }
}
console.log(`${scanned} files scanned, ${found} problem(s) found.`);
process.exit(found ? 1 : 0);
