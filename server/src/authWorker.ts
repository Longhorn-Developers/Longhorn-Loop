/**
 * `loop-auth` — the UT Austin SAML sign-in Worker, served on
 * https://auth.longhorndevelopers.org. Config: wrangler.auth.toml.
 *
 * Separate from the main `loop-db` Worker (src/worker.ts) on purpose; see the
 * header of routes/saml.worker.ts. Nothing here touches D1 yet.
 *
 * Deploy:  npx wrangler deploy -c wrangler.auth.toml
 */

import { Hono } from 'hono';
import { samlRoutes, type SamlEnv } from './routes/saml.worker';

const app = new Hono<{ Bindings: SamlEnv }>();

app.get('/health', (c) => c.json({ status: 'ok', service: 'loop-auth' }));
app.route('/saml', samlRoutes);

export default app;
