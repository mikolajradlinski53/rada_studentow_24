// Runs supabase/tests/access-rules.sql on the linked database (rolled back) and
// fails when a rule does not hold.
import { execSync } from 'node:child_process';

const out = execSync('npx --no-install supabase db query --linked -f supabase/tests/access-rules.sql --output-format json', {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
});
const { rows } = JSON.parse(out);
for (const r of rows) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.n} ${r.step}${r.ok ? '' : ` | expected: ${r.expected} | got: ${r.got}`}`);
const failed = rows.filter((r) => !r.ok).length;
console.log(`${rows.length - failed}/${rows.length} passed`);
if (failed || !rows.length) process.exit(1);
