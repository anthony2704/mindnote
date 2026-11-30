import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMindNoteServer } from './app.mjs';

const serverRoot = fileURLToPath(new URL('./', import.meta.url));
const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || '127.0.0.1';
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be an integer between 0 and 65535.');
const configuredOrigins = process.env.MINDNOTE_ALLOWED_ORIGINS;
const allowedOrigins = configuredOrigins === undefined ? undefined : configuredOrigins.split(',').map(value => value.trim()).filter(Boolean);
if (process.env.NODE_ENV === 'production' && !allowedOrigins?.length) {
  throw new Error('Set MINDNOTE_ALLOWED_ORIGINS to the exact extension origin before starting in production.');
}
const app = createMindNoteServer({
  dbPath: process.env.MINDNOTE_DB_PATH || path.join(serverRoot, 'data', 'mindnote.sqlite'),
  allowedOrigins,
});
app.server.listen(port, host, () => {
  const address = app.server.address();
  console.log(`MindNote account service: http://${host}:${address.port}`);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void app.close().catch(() => { process.exitCode = 1; }); });
