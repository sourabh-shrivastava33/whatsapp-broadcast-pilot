import { logger } from '../logger.js';

/**
 * Transactional email. Uses Resend's HTTP API when RESEND_API_KEY and MAIL_FROM are set.
 * Without them, nothing is sent: in development the message is printed to the console so flows
 * can be tested; callers get { delivered: false } and must not pretend the email went out.
 */
/** Messages "sent" during tests (NODE_ENV=test), for assertions. */
export const testOutbox = [];

export async function sendMail({ to, subject, text }) {
  if (process.env.NODE_ENV === 'test') {
    testOutbox.push({ to, subject, text });
    return { delivered: false, reason: 'TEST' };
  }
  const key = process.env.RESEND_API_KEY;
  const from = process.env.MAIL_FROM;
  if (!key || !from) {
    if (process.env.NODE_ENV === 'development') {
      console.log(`\n📧 [dev mail, not sent] To: ${to}\nSubject: ${subject}\n${text}\n`);
    }
    return { delivered: false, reason: 'EMAIL_NOT_CONFIGURED' };
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to, subject, text }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`Resend responded ${res.status}`);
    return { delivered: true };
  } catch (err) {
    logger.warn('Email send failed', { error: err.message, subject });
    return { delivered: false, reason: 'SEND_FAILED' };
  }
}

export const isEmailConfigured = () => Boolean(process.env.RESEND_API_KEY && process.env.MAIL_FROM);
