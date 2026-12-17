import express from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import * as c from './auth.controller.js';
import { protect } from './auth.middleware.js';
import { ah } from '../../lib/http.js';

const router = express.Router();

// Credential endpoints: 10 attempts per 15 min per IP+email.
const credentialLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: process.env.NODE_ENV === 'test' ? 1000 : 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `${ipKeyGenerator(req.ip)}:${String(req.body?.email || '').toLowerCase()}`,
  message: { error: 'Too many attempts. Please wait a few minutes and try again.' },
});

router.post('/register', credentialLimiter, ah(c.register));
router.post('/login', credentialLimiter, ah(c.login));
router.post('/logout', ah(c.logout));
router.post('/logout-all', protect, ah(c.logoutAll));
router.post('/password/forgot', credentialLimiter, ah(c.requestPasswordReset));
router.post('/password/reset', credentialLimiter, ah(c.resetPassword));
router.post('/password/change', protect, ah(c.changePassword));
router.post('/email/verify', ah(c.verifyEmail));
router.post('/email/resend', protect, ah(c.resendVerification));
router.get('/me', protect, ah(c.getMe));
router.patch('/me', protect, ah(c.updateMe));
router.get('/workspaces', protect, ah(c.getWorkspaces));
router.post('/workspaces', protect, ah(c.createWorkspace));

export default router;
