// Refuse to run destructive scripts against anything but a local database.
export function assertLocalDatabase(scriptName) {
  const url = process.env.DATABASE_URL || '';
  let host = '';
  try { host = new URL(url).hostname; } catch { /* invalid URL */ }
  const local = ['localhost', '127.0.0.1', '::1'].includes(host);
  if (!local || process.env.NODE_ENV === 'production') {
    console.error(`${scriptName} refuses to run: DATABASE_URL must point to localhost and NODE_ENV must not be production.`);
    process.exit(1);
  }
}
