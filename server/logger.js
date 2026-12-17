import fs from 'fs';
import { basePrisma } from './db.js';
import { getTenantId, tenantContext } from './context.js';

// File sink is opt-in (LOG_FILE=path). Production should log to stdout only.
const LOG_FILE = process.env.LOG_FILE;
const IS_TEST = process.env.NODE_ENV === 'test';

const SECRET_KEYS = /token|secret|password|authorization|accesstoken|apikey/i;
const PII_KEYS = /^(phone|from|to|recipient|recipient_id|email|rawValue|body|text)$/i;

/** Remove secrets and PII from structured log context before it is written anywhere. */
export function redact(value, depth = 0) {
  if (value == null || depth > 4) return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SECRET_KEYS.test(k)) out[k] = '[redacted]';
    else if (PII_KEYS.test(k)) out[k] = v == null ? v : '[pii]';
    else out[k] = redact(v, depth + 1);
  }
  return out;
}

class Logger {
  constructor() {
    this.stream = LOG_FILE ? fs.createWriteStream(LOG_FILE, { flags: 'a' }) : null;
  }

  _format(level, message, context = {}) {
    const timestamp = new Date().toISOString();
    const correlationId = context.correlationId || 'N/A';
    const safe = redact(context);
    const ctxString = Object.keys(safe).length > 0 ? ` | Context: ${JSON.stringify(safe)}` : '';
    return `[${timestamp}] [${level}] [Corr: ${correlationId}] ${message}${ctxString}`;
  }

  _write(level, message, context) {
    if (IS_TEST && level !== 'ERROR') return;
    const logLine = this._format(level, message, context);
    console.log(logLine);
    this.stream?.write(logLine + '\n');
  }

  info(message, context) { this._write('INFO', message, context); }
  debug(message, context) { if (process.env.NODE_ENV === 'development') this._write('DEBUG', message, context); }
  warn(message, context) { this._write('WARN', message, context); }

  error(message, context = {}, error) {
    const errorDetails = error ? ` | Stack: ${error.stack}` : '';
    const logLine = this._format('ERROR', message, context) + errorDetails;
    if (!IS_TEST) console.error(logLine);
    this.stream?.write(logLine + '\n');
    if (context.persist !== false) {
      this.audit('SYSTEM_ERROR', 'System', null, { message, error: error?.message, ...context })
        .catch((err) => console.error('Failed to persist audit log:', err.message));
    }
  }

  /**
   * Append to AuditLog. workspaceId/actor come from the tenancy context unless passed in metadata.
   */
  async audit(action, entity, entityId, metadata = {}) {
    try {
      const { workspaceId, actorUserId, ...rest } = metadata || {};
      await basePrisma.auditLog.create({
        data: {
          action,
          entity,
          entityId,
          workspaceId: workspaceId ?? getTenantId() ?? null,
          actorUserId: actorUserId ?? tenantContext.getStore()?.userId ?? null,
          metadata: redact(rest),
        },
      });
    } catch (err) {
      console.error('CRITICAL: Audit logging failed:', err.message);
    }
  }
}

export const logger = new Logger();
