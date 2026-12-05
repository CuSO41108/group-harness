import { existsSync } from 'node:fs';
import { serve } from '@hono/node-server';
import { z } from 'zod';
import { createApp } from './app.js';
import { loadRuntimeManager } from './runtime-manager.js';

if (existsSync('.env')) process.loadEnvFile('.env');
const port = z.coerce.number().int().min(1).max(65535).parse(process.env.PORT ?? '3001');
const hostname = process.env.HOST ?? '127.0.0.1';
const manager = await loadRuntimeManager();
const app = createApp({ manager, ...(process.env.CORS_ORIGIN ? { corsOrigin: process.env.CORS_ORIGIN } : {}) });
const server = serve({ fetch: app.fetch, port, hostname }, info => {
  console.log(`Team Knowledge Harness listening on http://${hostname}:${info.port}`);
});
server.once('error', () => { void manager.close().finally(() => { process.exitCode = 1; }); });
const stop = () => server.close(() => { void manager.close(); });
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
