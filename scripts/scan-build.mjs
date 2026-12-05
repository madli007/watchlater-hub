// Fails if the built site contains anything that looks like a secret.
// Usage: node scripts/scan-build.mjs apps/web/dist
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2] ?? 'apps/web/dist';
const problems = [];

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else yield p;
  }
}

const decodeJwtPayload = (token) => {
  try {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
};

for (const file of walk(root)) {
  if (/pglite|initdb/i.test(file)) problems.push(`${file}: PGlite (mock backend) in build`);
  if (!/\.(js|html|css|json|webmanifest|map|txt)$/.test(file)) continue;
  const text = readFileSync(file, 'utf8');
  // New-style secret keys
  for (const m of text.matchAll(/sb_secret_[A-Za-z0-9_-]{10,}/g)) problems.push(`${file}: secret key ${m[0].slice(0, 16)}…`);
  // Legacy JWT keys: anon is fine, service_role is not
  for (const m of text.matchAll(/eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g)) {
    const payload = decodeJwtPayload(m[0]);
    if (payload?.role && payload.role !== 'anon') problems.push(`${file}: JWT with role ${payload.role}`);
  }
  // Database connection strings / passwords
  for (const m of text.matchAll(/postgres(?:ql)?:\/\/[^\s"'`]+:[^\s"'`@]+@/g)) problems.push(`${file}: database URL ${m[0].slice(0, 24)}…`);
  // Mock backend must never ship
  if (text.includes('__wlhMock') || text.includes('pravilno-geslo-123')) problems.push(`${file}: mock backend in build`);
  if (file.endsWith('.map')) problems.push(`${file}: source map in build`);
}

if (problems.length) {
  console.error('Build scan FAILED:\n' + problems.map((p) => ' - ' + p).join('\n'));
  process.exit(1);
}
console.log(`Build scan OK (${root})`);
