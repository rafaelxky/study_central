// Wrangler runs this before bundling. On Cloudflare's builds of main it applies pending D1
// migrations, and a failure stops the deploy. Local commands and other branches do nothing.
import { execSync } from 'node:child_process'

if (process.env.WORKERS_CI === '1' && process.env.WORKERS_CI_BRANCH === 'main') {
  execSync('npm run d1:migrate', { stdio: 'inherit' })
}
