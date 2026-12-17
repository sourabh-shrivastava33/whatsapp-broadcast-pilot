import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import cookieParser from "cookie-parser";
import pg from "pg";
import { prisma, basePrisma } from "./db.js";
import fs from "fs";
import path from "path";
import multer from "multer";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { createClient } from "@supabase/supabase-js";
import {
  BROADCAST_STATUS,
  TEMPLATE_STATUS,
  META_API_BASE_URL,
  META_API_VERSION,
  QUALITY_RATINGS,
} from "./constants.js";
import { TIER_LIMITS } from "./broadcastEngine.js";
import http from "http";
import crypto from "crypto";
import { logger } from "./logger.js";
import {
  sendSuccess,
  sendError,
  calculateHash,
  sanitizeAccount,
  fetchWithTimeout,
  normalizePhone,
  logAction,
} from "./utils.js";
import { initSocket, getIO } from "./socket.js";
import { getWhatsAppMediaUrl } from "./whatsapp.js";
import { getInboundOptInData } from "./leadOptIn.js";
import { trackActivation } from "./modules/activation/activation.service.js";
import authRoutes from "./modules/auth/auth.routes.js";
import membershipRoutes from "./modules/membership/membership.routes.js";
import { tenancyMiddleware } from "./middleware/tenancy.js";
import { protect } from "./modules/auth/auth.middleware.js";
import { requirePermission, requireRole, requireRoleAtLeast } from "./middleware/rbac.js";
import { PERMISSIONS, ROLES } from "./constants/permissions.js";
import { runAsTenant, runAsSystem } from "./context.js";
import { errorHandler } from "./lib/http.js";
import { verifyHmacSha256 } from "./lib/crypto.js";
import { assertProductionConfig, API_URL } from "./config/env.js";
import leadsRoutes from "./modules/leads/leads.routes.js";
import tasksRoutes from "./modules/tasks/tasks.routes.js";
import projectsRoutes from "./modules/projects/projects.routes.js";
import formsRoutes from "./modules/forms/forms.routes.js";
import integrationsRoutes from "./modules/integrations/integrations.routes.js";
import publicRoutes from "./modules/public/public.routes.js";
import inboxRoutes from "./modules/messaging/inbox.routes.js";
import dashboardRoutes from "./modules/dashboard/dashboard.routes.js";
import aiRoutes from "./modules/ai/ai.routes.js";
import billingRoutes, { publicPlansHandler, razorpayWebhook } from "./modules/billing/billing.routes.js";
import workspaceRoutes, { invitationRouter } from "./modules/workspace/workspace.routes.js";
import demoRoutes, { demoCreateRouter } from "./modules/demo/demo.routes.js";
import { processInboundMessage, processStatus } from "./modules/messaging/inbound.js";
import { handleLeadgenChange } from "./modules/integrations/metaLeadAds.js";

if (process.env.NODE_ENV !== "production") {
  dotenv.config({ path: '../.env' });
}

const IS_PRODUCTION = process.env.NODE_ENV === "production";
assertProductionConfig();
// Comma-separated list of web origins allowed to call the API with credentials.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGIN || "http://localhost:3000,http://localhost:5173")
  .split(",").map((o) => o.trim().replace(/\/$/, "")).filter(Boolean);

// prisma imported from ./db.js

const app = express();
app.set("trust proxy", 1); // Fix for express-rate-limit when using ngrok/proxies
// Exact path matching so permission rules (regex on req.path) cannot be bypassed via case or trailing slash.
app.set("case sensitive routing", true);
app.set("strict routing", true);
app.disable("x-powered-by");

// ─── Security Headers (Helmet) ────────────────────────────────────
app.use(
  helmet({
    contentSecurityPolicy: false, // Disabled: frontend is served separately; enabling breaks API responses
    crossOriginEmbedderPolicy: false,
  }),
);

// ─── CORS ─────────────────────────────────────────────────────────
const corsOptions = {
  origin: (origin, cb) => cb(null, !origin || ALLOWED_ORIGINS.includes(origin.replace(/\/$/, ""))),
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Workspace-Id", "X-Correlation-Id", "X-Requested-With"],
  credentials: true,
};
app.use(cors(corsOptions));
app.use(cookieParser());

const httpServer = http.createServer(app);
const io = initSocket(httpServer, {
  cors: { origin: ALLOWED_ORIGINS, methods: ["GET", "POST"], credentials: true },
});

// ─── Middleware ───────────────────────────────────────────────────

// Correlation ID & Request Logger
app.use((req, res, next) => {
  const incoming = String(req.headers["x-correlation-id"] || "");
  req.correlationId = /^[A-Za-z0-9-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID();
  res.setHeader("X-Correlation-Id", req.correlationId);

  const start = Date.now();
  res.on("finish", () => {
    const duration = Date.now() - start;
    logger.info(`${req.method} ${req.path} ${res.statusCode} (${duration}ms)`, {
      correlationId: req.correlationId,
      method: req.method,
      path: req.path,
      statusCode: res.statusCode,
      duration,
    });
  });
  next();
});

// ─── Rate Limiters ────────────────────────────────────────────────

/** General API limiter: 200 requests per 15 minutes per IP */
// Coarse abuse guard per IP. An office of salespeople often shares one IP and the app makes
// several calls per screen, so this is generous; sensitive routes have their own tighter limits.
const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.API_RATE_LIMIT_PER_15M) || 1500,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests, please try again later." },
});

// Queues. Workers run in this process unless RUN_WORKERS=false (then run `node workers.js` separately).
import { broadcastQueue, incomingMessageQueue } from "./queue.js";
if (process.env.RUN_WORKERS !== "false" && process.env.NODE_ENV !== "test") {
  await import("./workers.js");
}

/** Broadcast limiter: 10 per 15 minutes (prevent runaway broadcast triggers) */
const broadcastLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: "Broadcast rate limit exceeded. Max 10 broadcasts per 15 minutes.",
  },
});

/** Webhook limiter: 1000 per 15 minutes (Meta sends bursts of status updates) */
const webhookLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1000,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => false,
});

app.use("/api/webhooks", webhookLimiter);
app.use("/api/health", (req, res, next) => next()); // Ensure health is before protected /api
app.use("/api", generalLimiter);

// fetchWithTimeout moved to utils.js

const PORT = process.env.PORT || 10000;

// ============================================
// Security: Webhook Signature Verification
// ============================================
// Meta webhooks: keep the raw body and verify X-Hub-Signature-256 (constant-time). Fails closed.
const captureRawBody = (req, res, buf) => {
  if (req.originalUrl.startsWith("/api/webhooks")) req.rawBody = Buffer.from(buf);
};

// Razorpay webhook needs the exact raw bytes.
app.post("/api/billing/webhook/razorpay", express.raw({ type: "*/*", limit: "1mb" }), (req, res, next) =>
  Promise.resolve(razorpayWebhook(req, res)).catch(next));

app.use(express.json({ verify: captureRawBody, limit: "2mb" }));

// ============================================
// Media Storage Configuration
// ============================================

// ============================================
// Media Storage Configuration (Supabase Cloud)
// ============================================

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SECRET_KEY; // Use Secret Key for backend

// File storage is optional: without Supabase credentials, uploads return 503 with a clear message.
const supabase = supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;
if (!supabase) console.warn("⚠️  File storage (Supabase) not configured: media uploads are disabled.");
const requireStorage = (req, res, next) =>
  supabase ? next() : res.status(503).json({ error: "File uploads are not configured on this server yet.", code: "STORAGE_NOT_CONFIGURED" });

const storage = multer.memoryStorage(); // Stream directly to memory

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
});

// ============================================
// Core & Health Check
// ============================================
app.get("/", (req, res) => {
  res.json({ 
    status: "online", 
    service: "WhatsApp Broadcast CRM API",
    version: "1.0.0",
    timestamp: new Date()
  });
});

// ─── Public (unauthenticated) endpoints ───────────────────────────
app.use("/api/public", publicRoutes);
app.get("/api/plans", publicPlansHandler);
app.use("/api/invitations", invitationRouter);
app.use("/api/demo-workspace", protect, demoCreateRouter);

// ─── RBAC Route Permission Map ─────────────────────────────────────
// Maps route patterns to required permissions by HTTP method.
// Routes not listed here will still require auth + tenancy but no specific permission.
const ROUTE_PERMISSIONS = [
  // Accounts
  { pattern: /^\/accounts$/, methods: ['GET'], permission: PERMISSIONS.ACCOUNTS_VIEW },
  { pattern: /^\/accounts/, methods: ['PUT', 'DELETE'], permission: PERMISSIONS.ACCOUNTS_MANAGE },

  // Meta API (Account management actions)
  { pattern: /^\/meta\//, methods: ['POST'], permission: PERMISSIONS.ACCOUNTS_MANAGE },

  // Contacts
  { pattern: /^\/contacts\/blocklist$/, methods: ['GET'], permission: PERMISSIONS.CONTACTS_VIEW },
  { pattern: /^\/contacts\/import$/, methods: ['POST'], permission: PERMISSIONS.CONTACTS_MANAGE },
  { pattern: /^\/contacts\/[^/]+\/block$/, methods: ['POST'], permission: PERMISSIONS.CONTACTS_MANAGE },
  { pattern: /^\/contacts\/[^/]+\/unblock$/, methods: ['POST'], permission: PERMISSIONS.CONTACTS_MANAGE },
  { pattern: /^\/contacts\/[^/]+$/, methods: ['DELETE'], permission: PERMISSIONS.CONTACTS_DELETE },
  { pattern: /^\/contacts\/[^/]+$/, methods: ['PATCH'], permission: PERMISSIONS.CONTACTS_MANAGE },
  { pattern: /^\/contacts$/, methods: ['GET'], permission: PERMISSIONS.CONTACTS_VIEW },
  { pattern: /^\/contacts$/, methods: ['POST'], permission: PERMISSIONS.CONTACTS_MANAGE },

  // Segments
  { pattern: /^\/segments/, methods: ['GET'], permission: PERMISSIONS.CONTACTS_VIEW },
  { pattern: /^\/segments$/, methods: ['POST'], permission: PERMISSIONS.CONTACTS_MANAGE },

  // Templates
  { pattern: /^\/templates\/[^/]+\/submit$/, methods: ['POST'], permission: PERMISSIONS.TEMPLATES_MANAGE },
  { pattern: /^\/templates$/, methods: ['GET'], permission: PERMISSIONS.TEMPLATES_VIEW },
  { pattern: /^\/templates$/, methods: ['POST'], permission: PERMISSIONS.TEMPLATES_MANAGE },
  { pattern: /^\/templates\//, methods: ['PUT'], permission: PERMISSIONS.TEMPLATES_MANAGE },

  // Broadcasts
  { pattern: /^\/broadcasts$/, methods: ['GET'], permission: PERMISSIONS.BROADCASTS_VIEW },
  { pattern: /^\/broadcasts$/, methods: ['POST'], permission: PERMISSIONS.BROADCASTS_MANAGE },
  { pattern: /^\/broadcasts\/[^/]+$/, methods: ['GET'], permission: PERMISSIONS.BROADCASTS_VIEW },
  { pattern: /^\/broadcasts\/[^/]+\/(pause|resume|cancel)$/, methods: ['PUT'], permission: PERMISSIONS.BROADCASTS_MANAGE },

  // Media
  { pattern: /^\/media\/upload$/, methods: ['POST'], permission: PERMISSIONS.MEDIA_MANAGE },
  { pattern: /^\/media\/[^/]+\/duplicate$/, methods: ['POST'], permission: PERMISSIONS.MEDIA_MANAGE },
  { pattern: /^\/media\/[^/]+\/move$/, methods: ['PATCH'], permission: PERMISSIONS.MEDIA_MANAGE },
  { pattern: /^\/media\/[^/]+\/archive$/, methods: ['POST'], permission: PERMISSIONS.MEDIA_MANAGE },
  { pattern: /^\/media\/[^/]+\/usage$/, methods: ['GET'], permission: PERMISSIONS.MEDIA_VIEW },
  { pattern: /^\/media\/[^/]+$/, methods: ['DELETE'], permission: PERMISSIONS.MEDIA_MANAGE },
  { pattern: /^\/media\/[^/]+$/, methods: ['PATCH'], permission: PERMISSIONS.MEDIA_MANAGE },
  { pattern: /^\/media$/, methods: ['GET'], permission: PERMISSIONS.MEDIA_VIEW },
  { pattern: /^\/media\/proxy$/, methods: ['GET'], permission: PERMISSIONS.MEDIA_VIEW },

  // Folders
  { pattern: /^\/folders$/, methods: ['GET'], permission: PERMISSIONS.MEDIA_VIEW },
  { pattern: /^\/folders$/, methods: ['POST'], permission: PERMISSIONS.MEDIA_MANAGE },

  // Inbox
  { pattern: /^\/inbox\/[^/]+\/send$/, methods: ['POST'], permission: PERMISSIONS.INBOX_SEND },
  { pattern: /^\/inbox/, methods: ['GET'], permission: PERMISSIONS.INBOX_VIEW },

  // Webhooks (Admin+)
  { pattern: /^\/webhook-settings\/meta-sync$/, methods: ['POST'], permission: PERMISSIONS.WEBHOOKS_MANAGE },
  { pattern: /^\/webhook-settings\/test$/, methods: ['POST'], permission: PERMISSIONS.WEBHOOKS_MANAGE },
  { pattern: /^\/webhook-settings$/, methods: ['GET'], permission: PERMISSIONS.WEBHOOKS_VIEW },
  { pattern: /^\/webhook-settings$/, methods: ['POST'], permission: PERMISSIONS.WEBHOOKS_MANAGE },

  // Audit Logs (Admin+)
  { pattern: /^\/audit-logs$/, methods: ['GET'], permission: PERMISSIONS.AUDIT_VIEW },

  // Stats / Analytics
  { pattern: /^\/stats\//, methods: ['GET'], permission: PERMISSIONS.WORKSPACE_VIEW },
  { pattern: /^\/system\//, methods: ['GET'], permission: PERMISSIONS.WORKSPACE_VIEW },
];

// ─── Authentication Routes ─────────────────────────────────────────
app.use("/api/auth", authRoutes);

// Apply protection, tenancy, and RBAC to all API routes
app.use("/api", (req, res, next) => {
  // Skip protection for public endpoints
  if (req.path === '/health' || req.path === '/webhooks' || req.path.startsWith('/billing/webhook/')) {
    return next();
  }
  protect(req, res, () => {
    tenancyMiddleware(req, res, () => {
      // ─── RBAC Enforcement ─────────────────────────────
      const matchedRule = ROUTE_PERMISSIONS.find(
        (rule) => rule.pattern.test(req.path) && rule.methods.includes(req.method)
      );

      if (matchedRule) {
        return requirePermission(matchedRule.permission)(req, res, next);
      }

      // No specific permission rule — allow (auth + tenancy is enough)
      next();
    });
  });
});

// ─── Module Routes (protected by upstream auth + tenancy + RBAC) ───
app.use("/api/members", membershipRoutes);
app.use("/api/leads", leadsRoutes);
app.use("/api/tasks", tasksRoutes);
app.use("/api/projects", projectsRoutes);
app.use("/api/forms", formsRoutes);
app.use("/api/integrations", integrationsRoutes);
app.use("/api/inbox", inboxRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/ai", aiRoutes);
app.use("/api/billing", billingRoutes);
app.use("/api/workspace", workspaceRoutes);
app.use("/api/demo", demoRoutes);



app.get("/api/health", async (req, res) => {
  try {
    // Basic DB check to ensure connectivity
    await basePrisma.$queryRaw`SELECT 1`;
    res.json({ status: "healthy" });
  } catch (error) {
    res.status(503).json({ status: "unhealthy" });
  }
});

// ============================================
// Media API
// ============================================

// Allowed upload types, checked by file signature (magic bytes), not the client-declared type.
const SNIFF = [
  { mime: "image/jpeg", ext: ".jpg", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: "image/png", ext: ".png", test: (b) => b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: "image/webp", ext: ".webp", test: (b) => b.slice(0, 4).toString() === "RIFF" && b.slice(8, 12).toString() === "WEBP" },
  { mime: "application/pdf", ext: ".pdf", test: (b) => b.slice(0, 5).toString() === "%PDF-" },
  { mime: "video/mp4", ext: ".mp4", test: (b) => b.slice(4, 8).toString() === "ftyp" },
];
export const sniffFile = (buf) => SNIFF.find((s) => buf && buf.length > 12 && s.test(buf)) || null;

app.post("/api/media/upload", requireStorage, upload.single("file"), async (req, res) => {
  const { correlationId } = req;
  if (!req.file) {
    return sendError(res, null, "No file uploaded", 400, { correlationId });
  }
  const sniffed = sniffFile(req.file.buffer);
  if (!sniffed) {
    return res.status(415).json({ error: "Upload a JPG, PNG, WebP, PDF or MP4 file.", code: "UNSUPPORTED_FILE" });
  }
  req.file.mimetype = sniffed.mime;

  try {
    const file = req.file;
    const { tags, campaign, language, purpose, folderId } = req.body;

    // 1. Calculate Hash for Duplicate Detection
    const hash = calculateHash(file.buffer);
    const existingMedia = await prisma.media.findFirst({
      where: { metadata: { path: ["hash"], equals: hash } },
    });

    if (existingMedia) {
      logger.info(`♻️ Duplicate media detected: ${existingMedia.id}`, {
        correlationId,
      });
      return sendSuccess(res, existingMedia);
    }

    // Tenant-prefixed, unguessable object key. Files in this bucket are public marketing collateral
    // (brochures, project photos) shared with buyers; customer documents must not be uploaded here.
    const fileName = `${req.workspaceId}/${crypto.randomUUID()}${sniffed.ext}`;

    // 2. Upload to Supabase 'media' bucket
    const { data: uploadData, error: uploadError } = await supabase.storage
      .from("media")
      .upload(fileName, file.buffer, {
        contentType: file.mimetype,
        upsert: false,
      });

    if (uploadError) {
      return sendError(res, uploadError, "Cloud storage upload failed", 500, {
        correlationId,
      });
    }

    // 3. Get Public URL
    const { data: urlData } = supabase.storage
      .from("media")
      .getPublicUrl(fileName);
    const fileUrl = urlData.publicUrl;

    // 4. Determine media type based on mimetype
    let type = "DOCUMENT";
    if (file.mimetype.startsWith("image/")) type = "IMAGE";
    else if (file.mimetype.startsWith("video/")) type = "VIDEO";
    else if (file.mimetype.startsWith("audio/")) type = "AUDIO";

    // 5. Save to Database
    const media = await prisma.media.create({
      data: {
        workspaceId: req.workspaceId,
        url: fileUrl,
        filename: fileName,
        type: type,
        size: file.size,
        tags: (() => { try { return tags ? (typeof tags === "string" ? JSON.parse(tags) : tags) : []; } catch { return []; } })(),
        campaign: campaign || null,
        language: language || null,
        purpose: purpose || null,
        folderId: folderId || null,
        metadata: {
          hash,
          mimetype: file.mimetype,
          originalName: file.originalname,
          // Future: add width, height if image
        },
      },
    });

    logger.info(`✅ Media uploaded successfully: ${media.id}`, {
      correlationId,
    });
    res.json(media);
  } catch (error) {
    return sendError(res, error, "Failed to process media", 500, {
      correlationId,
    });
  }
});

app.get("/api/media", async (req, res) => {
  try {
    const {
      type,
      campaign,
      archived,
      folderId,
      page = 1,
      limit = 20,
      sort = "desc",
      search,
    } = req.query;
    const skip = (parseInt(page) - 1) * parseInt(limit);

    const where = {
      ...(type && type !== "ALL" && { type }),
      ...(campaign && { campaign }),
      ...(folderId && { folderId }),
      isArchived: archived === "true",
      ...(search && {
        OR: [
          { filename: { contains: search, mode: "insensitive" } },
          { campaign: { contains: search, mode: "insensitive" } },
          { tags: { array_contains: search } },
        ],
      }),
    };

    const [media, total] = await Promise.all([
      prisma.media.findMany({
        where,
        orderBy: { createdAt: sort },
        skip,
        take: parseInt(limit),
        include: { folder: true },
      }),
      prisma.media.count({ where }),
    ]);

    res.json({
      data: media,
      pagination: {
        total,
        page: parseInt(page),
        limit: parseInt(limit),
        pages: Math.ceil(total / parseInt(limit)),
      },
    });
  } catch (error) {
    res.status(500).json({ error: "Failed to fetch media library" });
  }
});

app.post("/api/media/:id/duplicate", async (req, res) => {
  const { correlationId } = req;
  try {
    const original = await prisma.media.findUnique({
      where: { id: req.params.id },
    });
    if (!original)
      return sendError(res, null, "Media not found", 404, { correlationId });

    const copy = await prisma.media.create({
      data: {
        ...original,
        id: undefined,
        filename: `Copy of ${original.filename}`,
        createdAt: undefined,
        updatedAt: undefined,
        usageCount: 0,
      },
    });
    sendSuccess(res, copy);
  } catch (error) {
    sendError(res, error, "Duplication failed", 500, { correlationId });
  }
});

app.patch("/api/media/:id/move", async (req, res) => {
  const { correlationId } = req;
  try {
    const { folderId } = req.body;
    const media = await prisma.media.update({
      where: { id: req.params.id },
      data: { folderId: folderId || null },
    });
    sendSuccess(res, media);
  } catch (error) {
    sendError(res, error, "Move failed", 500, { correlationId });
  }
});

app.get("/api/folders", async (req, res) => {
  try {
    const folders = await prisma.folder.findMany({
      include: { _count: { select: { media: true } } },
      orderBy: { name: "asc" },
    });
    res.json(folders);
  } catch (error) {
    res.status(500).json({ error: "Failed to fetch folders" });
  }
});

app.post("/api/folders", async (req, res) => {
  try {
    const { name, parentId } = req.body;
    const folder = await prisma.folder.create({
      data: { name, parentId },
    });
    res.json(folder);
  } catch (error) {
    res.status(500).json({ error: "Failed to create folder" });
  }
});

app.patch("/api/media/:id", async (req, res) => {
  const { correlationId } = req;
  try {
    const { tags, campaign, language, purpose, status, isArchived } = req.body;
    const media = await prisma.media.update({
      where: { id: req.params.id },
      data: {
        ...(tags && { tags }),
        ...(campaign !== undefined && { campaign }),
        ...(language !== undefined && { language }),
        ...(purpose !== undefined && { purpose }),
        ...(status && { status }),
        ...(isArchived !== undefined && { isArchived }),
      },
    });
    sendSuccess(res, media);
  } catch (error) {
    sendError(res, error, "Update failed", 500, { correlationId });
  }
});

app.post("/api/media/:id/archive", async (req, res) => {
  const { correlationId } = req;
  try {
    const media = await prisma.media.update({
      where: { id: req.params.id },
      data: {
        isArchived: true,
        status: "archived",
      },
    });
    sendSuccess(res, media);
  } catch (error) {
    sendError(res, error, "Archive failed", 500, { correlationId });
  }
});

app.get("/api/media/:id/usage", async (req, res) => {
  const { correlationId } = req;
  try {
    const media = await prisma.media.findUnique({
      where: { id: req.params.id },
    });
    if (!media)
      return sendError(res, null, "Media not found", 404, { correlationId });

    // Find templates using this URL
    const templates = await prisma.template.findMany({
      where: { mediaUrl: media.url },
      select: { id: true, name: true, status: true },
    });

    // Find chat messages using this URL
    const messages = await prisma.chatMessage.findMany({
      where: { mediaUrl: media.url },
      select: { id: true, contactId: true, timestamp: true },
      take: 10,
    });

    sendSuccess(res, { templates, recentMessages: messages });
  } catch (error) {
    sendError(res, error, "Usage fetch failed", 500, { correlationId });
  }
});

app.delete("/api/media/:id", async (req, res) => {
  const { correlationId } = req;
  try {
    const media = await prisma.media.findUnique({
      where: { id: req.params.id },
    });
    if (!media)
      return sendError(res, null, "Media not found", 404, { correlationId });

    // Safety check: is it used in any templates?
    const usageCount = await prisma.template.count({
      where: { mediaUrl: media.url },
    });

    if (usageCount > 0) {
      return sendError(
        res,
        null,
        "Cannot delete media currently in use by templates",
        400,
        { correlationId },
      );
    }

    // Delete from Supabase
    const { error: storageError } = await supabase.storage
      .from("media")
      .remove([media.filename]);

    if (storageError) {
      logger.error("Supabase delete error", {
        correlationId,
        error: storageError,
      });
      // Proceed with DB delete anyway if storage is gone or error is just "not found"
    }

    await prisma.media.delete({ where: { id: req.params.id } });
    sendSuccess(res, { success: true });
  } catch (error) {
    sendError(res, error, "Delete failed", 500, { correlationId });
  }
});

// Media proxy for Meta CDN URLs (registered before any /api/media/:id route).
// Only Meta-owned hosts are allowed, so the stored access token can never be sent elsewhere.
const META_MEDIA_HOSTS = [/\.fbsbx\.com$/, /\.whatsapp\.net$/, /\.fbcdn\.net$/, /^graph\.facebook\.com$/];
app.get("/api/media-proxy", requirePermission(PERMISSIONS.INBOX_VIEW), async (req, res) => {
  try {
    const { url, accountId } = req.query;
    let parsed;
    try { parsed = new URL(String(url)); } catch { return res.status(400).json({ error: "Invalid URL" }); }
    if (parsed.protocol !== "https:" || !META_MEDIA_HOSTS.some((re) => re.test(parsed.hostname))) {
      return res.status(400).json({ error: "Only WhatsApp media links can be proxied" });
    }
    const account = await prisma.account.findUnique({ where: { id: String(accountId || "") } });
    if (!account) return res.status(404).json({ error: "Account not found" });
    const response = await fetchWithTimeout(parsed.toString(), { headers: { Authorization: `Bearer ${account.accessToken}` }, redirect: "error" }, 20000);
    if (!response.ok) return res.status(502).json({ error: "Could not load media from WhatsApp" });
    const len = Number(response.headers.get("content-length") || 0);
    if (len > 25 * 1024 * 1024) return res.status(413).json({ error: "Media too large" });
    res.setHeader("Content-Type", response.headers.get("content-type") || "application/octet-stream");
    res.setHeader("Cache-Control", "private, max-age=300");
    res.send(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    logger.warn(`Media proxy error: ${error.message}`);
    res.status(502).json({ error: "Could not load media" });
  }
});

// Utility functions moved to utils.js

// ============================================
// Audit Log API
// ============================================

app.get("/api/audit-logs", async (req, res) => {
  try {
    const logs = await prisma.auditLog.findMany({
      where: { workspaceId: req.workspaceId },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    res.json(logs);
  } catch (error) {
    res.status(500).json({ error: "Fetch failed" });
  }
});

// ============================================
// Meta Media Resolution Helper
// ============================================

/**
 * Resolves a Meta media handle or ID to a local URL by downloading it.
 */
async function resolveMetaMedia(handle, accessToken) {
  if (!handle) return null;

  // If it's already a full URL (often the case with some Meta API responses), return it directly
  if (handle.startsWith("http")) return handle;

  try {
    // 1. Get metadata for the handle/ID
    const metadataRes = await fetchWithTimeout(
      `${META_API_BASE_URL}/${META_API_VERSION}/${handle}`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    );
    const metadata = await metadataRes.json();
    if (!metadataRes.ok || !metadata.url) {
      console.warn(
        `[MediaResolve] Failed to get metadata for ${handle}:`,
        metadata.error?.message,
      );
      return null;
    }

    // 2. Download the file
    const fileRes = await fetchWithTimeout(metadata.url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!fileRes.ok) return null;

    const buffer = await fileRes.arrayBuffer();
    const extension = metadata.mime_type?.split("/")[1]?.split(";")[0] || "png";
    const filename = `synced-${Date.now()}-${Math.random().toString(36).substring(7)}.${extension}`;

    // 3. Upload to Supabase 'media' bucket instead of local filesystem
    const { data: uploadData, error: uploadError } = await supabase.storage
      .from("media")
      .upload(filename, Buffer.from(buffer), {
        contentType: metadata.mime_type,
        upsert: false,
      });

    if (uploadError) {
      console.error(`[MediaResolve] Cloud storage upload failed:`, uploadError.message);
      return null;
    }

    // 4. Get Public URL
    const { data: urlData } = supabase.storage
      .from("media")
      .getPublicUrl(filename);
    
    return urlData.publicUrl;
  } catch (err) {
    console.error(`[MediaResolve] Error resolving ${handle}:`, err.message);
    return null;
  }
}

function parseMetaComponents(metaComponents) {
  let header = "";
  let body = "";
  let footer = "";
  let buttons = [];
  let variables = [];
  let headerType = "TEXT";
  let mediaHandle = null;
  let limitedTimeOffer = null;

  for (const comp of metaComponents) {
    if (comp.type === "HEADER") {
      header = comp.text || "";
      headerType = comp.format || "TEXT";
      // Extract media handle if available
      if (headerType !== "TEXT" && comp.example?.header_handle?.[0]) {
        mediaHandle = comp.example.header_handle[0];
      }
    } else if (comp.type === "BODY") body = comp.text || "";
    else if (comp.type === "FOOTER") footer = comp.text || "";
    else if (comp.type === "LIMITED_TIME_OFFER") {
      limitedTimeOffer = comp.limited_time_offer || {
        text: "Flash Sale!",
        has_expiration: true,
      };
    } else if (comp.type === "BUTTONS") {
      buttons = (comp.buttons || []).map((btn) => {
        // Map Meta button types to our local types
        let type = btn.type;
        if (type === "PHONE_NUMBER") type = "PHONE_NUMBER";
        else if (type === "URL") type = "URL";
        else if (type === "QUICK_REPLY") type = "QUICK_REPLY";
        else if (type === "OTP")
          type = "OTP"; // New for Authentication
        else if (type === "CATALOG") type = "CATALOG"; // New for Utility

        return {
          type,
          text: btn.text,
          url: btn.url,
          phone_number: btn.phone_number,
          otp_type: btn.otp_type,
          autofill_text: btn.autofill_text,
          package_name: btn.package_name,
          signature_hash: btn.signature_hash,
        };
      });
    }
  }

  const getVarNums = (text) => {
    if (!text) return [];
    const matches = [...text.matchAll(/\{\{(\d+)\}\}/g)];
    return [...new Set(matches.map((m) => m[1]))].sort(
      (a, b) => Number(a) - Number(b),
    );
  };

  const bodyVars = getVarNums(body);
  const headerVars = getVarNums(header);
  const allVarNums = [...new Set([...bodyVars, ...headerVars])].sort(
    (a, b) => Number(a) - Number(b),
  );

  const bodyComp = metaComponents.find((c) => c.type === "BODY");
  const headerComp = metaComponents.find((c) => c.type === "HEADER");

  variables = allVarNums.map((num) => {
    let sample = "sample";
    if (bodyComp?.example?.body_text?.[0]) {
      const idx = bodyVars.indexOf(num);
      if (idx !== -1 && bodyComp.example.body_text[0][idx])
        sample = bodyComp.example.body_text[0][idx];
    }
    if (headerComp?.example?.header_text?.[0]) {
      const idx = headerVars.indexOf(num);
      if (idx !== -1 && headerComp.example.header_text[idx])
        sample = headerComp.example.header_text[idx];
    }
    return { num, sample };
  });

  return {
    header,
    body,
    footer,
    buttons,
    variables,
    headerType,
    mediaHandle,
    limitedTimeOffer,
  };
}

// ============================================
// Meta API Integration
// ============================================

app.post("/api/meta/discover", async (req, res) => {
  const { businessId, accessToken } = req.body;
  if (!businessId || !accessToken) {
    return res
      .status(400)
      .json({ error: "businessId and accessToken are required" });
  }

  try {
    let discoveredNumbers = [];
    let lastError = null;

    // Strategy 1: Owned WABAs
    const ownedRes = await fetchWithTimeout(
      `${META_API_BASE_URL}/${META_API_VERSION}/${businessId}/owned_whatsapp_business_accounts`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    );
    let wabaData = await ownedRes.json();

    if (wabaData.error) {
      // Strategy 2: Client WABAs
      const clientRes = await fetchWithTimeout(
        `${META_API_BASE_URL}/${META_API_VERSION}/${businessId}/client_whatsapp_business_accounts`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
        },
      );
      wabaData = await clientRes.json();
    }

    if (!wabaData.error && wabaData.data) {
      for (const waba of wabaData.data) {
        const phoneRes = await fetchWithTimeout(
          `${META_API_BASE_URL}/${META_API_VERSION}/${waba.id}/phone_numbers`,
          {
            headers: { Authorization: `Bearer ${accessToken}` },
          },
        );
        const phoneData = await phoneRes.json();
        if (!phoneData.error && phoneData.data) {
          phoneData.data.forEach((phone) => {
            discoveredNumbers.push({
              phoneNumberId: phone.id,
              displayPhoneNumber: phone.display_phone_number,
              verifiedName: phone.verified_name,
              qualityRating: phone.quality_rating || QUALITY_RATINGS.UNKNOWN,
              wabaId: waba.id,
              wabaName: waba.name || "WhatsApp Business Account",
              accessToken,
            });
          });
        }
      }
    }

    // Strategy 3: Direct WABA ID
    if (discoveredNumbers.length === 0) {
      const directRes = await fetchWithTimeout(
        `${META_API_BASE_URL}/${META_API_VERSION}/${businessId}/phone_numbers`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
        },
      );
      const directData = await directRes.json();
      if (!directData.error && directData.data) {
        directData.data.forEach((phone) => {
          discoveredNumbers.push({
            phoneNumberId: phone.id,
            displayPhoneNumber: phone.display_phone_number,
            verifiedName: phone.verified_name,
            qualityRating: phone.quality_rating || QUALITY_RATINGS.UNKNOWN,
            wabaId: businessId,
            wabaName: "WhatsApp Business Account",
            accessToken,
          });
        });
      } else {
        lastError = directData.error?.message || wabaData.error?.message;
      }
    }

    if (discoveredNumbers.length > 0) {
      res.json({ numbers: discoveredNumbers });
    } else {
      res.status(400).json({ error: lastError || "No numbers found." });
    }
  } catch (error) {
    res.status(500).json({ error: "Discovery failed" });
  }
});

app.post("/api/meta/sync-templates", async (req, res) => {
  try {
    const accounts = await prisma.account.findMany({
      where: { isActive: true, isArchived: false },
    });
    if (accounts.length === 0)
      return res.status(400).json({ error: "No active accounts" });

    let totalSynced = 0;
    let errors = [];

    for (const account of accounts) {
      const response = await fetchWithTimeout(
        `${META_API_BASE_URL}/${META_API_VERSION}/${account.wabaId}/message_templates?fields=name,status,rejected_reason,category,language,components&limit=1000`,
        {
          headers: { Authorization: `Bearer ${account.accessToken}` },
        },
      );
      const data = await response.json();
      if (data.error) {
        errors.push(`${account.displayName}: ${data.error.message}`);
        continue;
      }
      if (data.data) {
        for (const metaTpl of data.data) {
          const {
            header,
            body,
            footer,
            buttons,
            variables,
            headerType,
            mediaHandle,
            limitedTimeOffer,
          } = parseMetaComponents(metaTpl.components);

          let status = metaTpl.status.toLowerCase();
          if (status.includes("pending")) status = TEMPLATE_STATUS.PENDING;
          else if (status.includes("approved"))
            status = TEMPLATE_STATUS.APPROVED;
          else if (status.includes("rejected"))
            status = TEMPLATE_STATUS.REJECTED;

          // Attempt to resolve media if handle is present
          let mediaUrl = null;
          if (mediaHandle) {
            console.log(`[Sync] Resolving media for template: ${metaTpl.name}`);
            mediaUrl = await resolveMetaMedia(mediaHandle, account.accessToken);
          }

          // Use basePrisma to handle global uniqueness correctly
          const existingTpl = await basePrisma.template.findUnique({
            where: { metaTemplateId: metaTpl.id }
          });

          if (existingTpl && existingTpl.workspaceId !== req.workspaceId) {
            // Never re-parent another workspace's template.
            continue;
          }
          if (existingTpl) {
            await prisma.template.update({
              where: { metaTemplateId: metaTpl.id },
              data: {
                name: metaTpl.name,
                status,
                category: metaTpl.category,
                language: metaTpl.language,
                header,
                headerType,
                mediaUrl: mediaUrl || undefined,
                body,
                footer,
                buttons,
                variables,
                rejectionReason: metaTpl.rejected_reason || null,
                isArchived: false,
                wabaId: account.wabaId,
              },
            });
          } else {
            await prisma.template.create({
              data: {
                metaTemplateId: metaTpl.id,
                name: metaTpl.name,
                status,
                category: metaTpl.category,
                language: metaTpl.language,
                header,
                headerType,
                mediaUrl,
                body,
                footer,
                buttons,
                variables,
                rejectionReason: metaTpl.rejected_reason || null,
                wabaId: account.wabaId,
              },
            });
          }
          totalSynced++;
        }
      }
    }
    res.json({
      success: true,
      count: totalSynced,
      errors: errors.length > 0 ? errors : undefined,
    });
  } catch (error) {
    console.error("DEBUG: Sync templates error:", error);
    res.status(500).json({ error: "Sync failed", details: error.message });
  }
});

app.post("/api/meta/sync-account", async (req, res) => {
  const {
    phoneNumberId,
    verifiedName,
    displayPhoneNumber,
    qualityRating,
    wabaId,
    wabaName,
    accessToken,
  } = req.body;
  try {
    // 1. Check if it exists GLOBALLY first to avoid unique constraint violations
    const existingGlobal = await basePrisma.account.findUnique({
      where: { phoneNumberId },
    });

    if (!phoneNumberId || !accessToken) {
      return res.status(400).json({ error: "phoneNumberId and accessToken are required" });
    }
    // Never move a number that belongs to another workspace.
    if (existingGlobal && existingGlobal.workspaceId !== req.workspaceId) {
      return res.status(409).json({
        error: "This WhatsApp number is already connected to another workspace. Disconnect it there first.",
        code: "NUMBER_IN_OTHER_WORKSPACE",
      });
    }
    // Prove the caller's token controls this phone number before storing it.
    const probe = await fetchWithTimeout(
      `${META_API_BASE_URL}/${META_API_VERSION}/${encodeURIComponent(phoneNumberId)}?fields=id,display_phone_number`,
      { headers: { Authorization: `Bearer ${accessToken}` } }, 10000,
    );
    const probeData = await probe.json().catch(() => ({}));
    if (!probe.ok || probeData.id !== phoneNumberId) {
      return res.status(400).json({ error: "This access token cannot access that phone number", code: "TOKEN_MISMATCH" });
    }

    let account;
    if (existingGlobal) {
      account = await prisma.account.update({
        where: { phoneNumberId },
        data: {
          displayName: verifiedName || displayPhoneNumber,
          accessToken,
          businessLabel: wabaName || "",
          qualityRating: qualityRating || QUALITY_RATINGS.UNKNOWN,
          wabaId: wabaId || "",
          displayPhoneNumber: displayPhoneNumber || "",
          isActive: true,
          isArchived: false,
        },
      });
    } else {
      // 3. If it doesn't exist anywhere, CREATE it (scoped to current workspace)
      account = await prisma.account.create({
        data: {
          displayName: verifiedName || displayPhoneNumber,
          phoneNumberId,
          accessToken,
          businessLabel: wabaName || "",
          qualityRating: qualityRating || QUALITY_RATINGS.UNKNOWN,
          wabaId: wabaId || "",
          displayPhoneNumber: displayPhoneNumber || "",
          isActive: true,
        },
      });
    }
    trackActivation(req.workspaceId, "FIRST_WHATSAPP_CONNECTION", req.user.id);
    res.status(201).json(sanitizeAccount(account));
  } catch (error) {
    return sendError(res, error, "Account sync failed", 500, { correlationId: req.correlationId });
  }
});

// ============================================
// Accounts API
// ============================================

app.get("/api/accounts", async (req, res) => {
  try {
    const accounts = await prisma.account.findMany({
      where: { isArchived: false },
    });
    res.json(sanitizeAccount(accounts));
  } catch (error) {
    res.status(500).json({ error: error.message || "Fetch failed" });
  }
});

app.get("/api/accounts/:id/health", async (req, res) => {
  const { correlationId } = req;
  try {
    const account = await prisma.account.findUnique({
      where: { id: req.params.id },
    });
    if (!account)
      return sendError(res, null, "Account not found", 404, { correlationId });

    logger.info(`🏥 Deep Health Check: ${account.displayName}`, {
      correlationId,
    });

    // 1. Fetch Phone Metrics
    const phoneRes = await fetchWithTimeout(
      `${META_API_BASE_URL}/${META_API_VERSION}/${account.phoneNumberId}?fields=messaging_limit_tier,quality_rating,status,id,display_phone_number,verified_name`,
      { headers: { Authorization: `Bearer ${account.accessToken}` } },
    );
    const phoneData = await phoneRes.json();

    if (!phoneRes.ok) {
      const isExpired =
        phoneData.error?.code === 190 ||
        phoneData.error?.error_subcode === 463 ||
        phoneData.error?.error_subcode === 467;
      const errorMsg = isExpired
        ? "Meta Session Expired. Please update your Access Token in Account Settings."
        : "Meta Phone API Error";
      logger.warn(`⚠️ Phone health check failed`, {
        correlationId,
        error: phoneData.error,
      });
      return sendError(
        res,
        phoneData.error,
        errorMsg,
        isExpired ? 401 : phoneRes.status,
        { correlationId },
      );
    }

    // 2. Fetch WABA Metrics
    const wabaRes = await fetchWithTimeout(
      `${META_API_BASE_URL}/${META_API_VERSION}/${account.wabaId}?fields=id,name,status,account_mode`,
      { headers: { Authorization: `Bearer ${account.accessToken}` } },
    );
    const wabaData = await wabaRes.json();

    if (!wabaRes.ok) {
      logger.warn(`⚠️ WABA health check failed`, {
        correlationId,
        error: wabaData.error,
      });
    }

    // 2.5 Fetch Templates for Quality Overview
    const templatesRes = await fetchWithTimeout(
      `${META_API_BASE_URL}/${META_API_VERSION}/${account.wabaId}/message_templates?limit=5`,
      { headers: { Authorization: `Bearer ${account.accessToken}` } },
    );
    const templatesData = await templatesRes.json();
    const templates = templatesData.data || [];

    // 3. Calculate Precise Health Score (Weighted Algorithm)
    let score = 100;

    // Quality Signal (Weight: 60%)
    if (phoneData.quality_rating === "YELLOW") score -= 30;
    else if (phoneData.quality_rating === "RED") score -= 60;
    else if (
      !phoneData.quality_rating ||
      phoneData.quality_rating === "UNKNOWN"
    )
      score -= 15;

    // Account Verification & Mode (Weight: 20%)
    if (wabaData.status !== "APPROVED") score -= 25;
    if (wabaData.account_mode === "SANDBOX") score -= 10;

    // Phone Connectivity (Weight: 20%)
    if (phoneData.status !== "CONNECTED") {
      if (phoneData.status === "FLAGGED" || phoneData.status === "BLOCKED")
        score -= 40;
      else score -= 20;
    }

    // Tier Penalty
    if (phoneData.messaging_limit_tier === "TIER_100") score -= 5;

    score = Math.max(0, score);

    // 4. Update Database Cache (Aligned with latest Meta Tiers: 250, 2K, 10K, 100K)
    const tierMap = {
      TIER_NOT_SET: 250,
      TIER_250: 250,
      TIER_1K: 1000,
      TIER_2K: 2000,
      TIER_10K: 10000,
      TIER_100K: 100000,
      TIER_UNLIMITED: 999999,
    };
    const limit = tierMap[phoneData.messaging_limit_tier] || 250;

    const updateData = {
      qualityRating: phoneData.quality_rating || "UNKNOWN",
      messagingLimit: limit,
      healthScore: score,
      accountMode: wabaData.account_mode || "SANDBOX",
    };

    logger.info(`📝 Updating account health in DB for ${account.id}`, {
      correlationId,
      updateData,
    });

    try {
      await prisma.account.update({
        where: { id: account.id },
        data: updateData,
      });
    } catch (dbError) {
      logger.error(
        `❌ Prisma update failed for account health: ${dbError.message}`,
        { correlationId, error: dbError },
      );
      // We don't want to fail the whole health check if DB update fails, but we should know why
    }

    // 5. Calculate Real Usage (Last 24h) from local activity
    const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [businessUsage, userUsage] = await Promise.all([
      prisma.messageLog.count({
        where: {
          broadcast: { accountId: account.id },
          sentAt: { gte: dayAgo },
          status: { in: ["sent", "delivered", "read"] },
        },
      }),
      prisma.chatMessage.count({
        where: {
          accountId: account.id,
          fromMe: false,
          timestamp: { gte: dayAgo },
        },
      }),
    ]);

    // Calculate dynamic reset time (Next UTC Midnight)
    const now = new Date();
    const nextMidnight = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
    );
    const diff = nextMidnight - now;
    const hours = Math.floor(diff / (1000 * 60 * 60));
    const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
    const resetStr = `${hours}h ${minutes}m`;

    return sendSuccess(res, {
      data: {
        score,
        status: phoneData.status || "UNKNOWN",
        quality: phoneData.quality_rating || "UNKNOWN",
        tier: phoneData.messaging_limit_tier || "TIER_NOT_SET",
        limit,
        mode: wabaData.account_mode || "SANDBOX",
        wabaStatus: wabaData.status || "UNKNOWN",
        verifiedName: phoneData.verified_name || account.displayName,
        displayPhoneNumber:
          phoneData.display_phone_number || account.displayPhoneNumber,
        id: account.id,
        lastUpdated: new Date(),
        alerts: deriveAlerts(phoneData, wabaData, score),
        recommendations: deriveRecommendations(phoneData, wabaData, score),
        templates: templates.map((t) => ({
          name: t.name,
          category: t.category,
          status: t.status,
          quality: t.quality_score?.score || "UNKNOWN",
          lastUpdated: new Date(),
        })),
        risk: {
          restrictions:
            wabaData.status === "APPROVED" ? "None" : wabaData.status,
          violations: 0,
          spamRate:
            phoneData.quality_rating === "GREEN"
              ? "Low"
              : phoneData.quality_rating === "YELLOW"
                ? "Medium"
                : "High",
          blocks:
            phoneData.quality_rating === "GREEN"
              ? "0.01%"
              : phoneData.quality_rating === "YELLOW"
                ? "0.45%"
                : "2.10%",
          reports: phoneData.quality_rating === "GREEN" ? "0.00%" : "0.05%",
        },
        usage: {
          businessInitiated: businessUsage,
          userInitiated: userUsage,
          resetTime: resetStr,
        },
      },
    });
  } catch (error) {
    return sendError(res, error, error.message || "Comprehensive health check failed", 500, {
      correlationId,
    });
  }
});

/** Helper to derive alerts based on health state */
function deriveAlerts(phone, waba, score) {
  const alerts = [];
  if (phone.quality_rating === "RED")
    alerts.push({
      type: "error",
      message: "Critical: Account quality is RED. High risk of suspension.",
      timestamp: new Date(),
    });
  if (phone.quality_rating === "YELLOW")
    alerts.push({
      type: "warning",
      message: "Warning: Quality dropped to YELLOW. Review recent templates.",
      timestamp: new Date(),
    });
  if (waba.status !== "APPROVED")
    alerts.push({
      type: "error",
      message: `Business account is ${waba.status}. Messaging may be restricted.`,
      timestamp: new Date(),
    });
  if (phone.status !== "CONNECTED")
    alerts.push({
      type: "warning",
      message: `Phone number status is ${phone.status}. Check Meta Dashboard.`,
      timestamp: new Date(),
    });
  if (waba.account_mode === "SANDBOX")
    alerts.push({
      type: "info",
      message: "Account is in Sandbox mode. Limits are heavily restricted.",
      timestamp: new Date(),
    });
  return alerts;
}

/** Helper to derive recommendations */
function deriveRecommendations(phone, waba, score) {
  const recs = [];
  if (score < 90)
    recs.push("Improve template quality to restore your health score.");
  if (waba.account_mode === "SANDBOX")
    recs.push("Complete business verification to move to production.");
  if (phone.messaging_limit_tier === "TIER_1K")
    recs.push(
      "Send 500+ high-quality messages daily to automatically upgrade to Tier 10K.",
    );
  if (phone.quality_rating === "GREEN" && score > 95)
    recs.push("Account is in peak health. Excellent work!");
  return recs;
}

app.put("/api/accounts/:id/enable", async (req, res) => {
  try {
    const account = await prisma.account.update({
      where: { id: req.params.id },
      data: { isActive: true },
    });
    res.json(sanitizeAccount(account));
  } catch (error) {
    res.status(500).json({ error: "Enable failed" });
  }
});

app.put("/api/accounts/:id/disable", async (req, res) => {
  try {
    const account = await prisma.account.update({
      where: { id: req.params.id },
      data: { isActive: false },
    });
    res.json(sanitizeAccount(account));
  } catch (error) {
    res.status(500).json({ error: "Disable failed" });
  }
});

app.delete("/api/accounts/:id", async (req, res) => {
  try {
    await prisma.account.update({
      where: { id: req.params.id },
      data: { isArchived: true, isActive: false },
    });
    res.status(204).send();
  } catch (error) {
    res.status(500).json({ error: "Delete failed" });
  }
});

// ============================================
// Contacts API
// ============================================

app.patch("/api/contacts/:id", async (req, res) => {
  try {
    const { leadStage, brokerageNotes, notes, tags } = req.body;
    const contact = await prisma.contact.update({
      where: { id: req.params.id },
      data: { leadStage, brokerageNotes, notes, tags },
    });
    res.json(contact);
  } catch (error) {
    res.status(500).json({ error: "Update failed" });
  }
});

app.get("/api/contacts", async (req, res) => {
  try {
    const contacts = await prisma.contact.findMany({
      orderBy: { updatedAt: "desc" },
    });
    res.json(contacts);
  } catch (error) {
    res.status(500).json({ error: "Fetch failed" });
  }
});

app.post("/api/contacts", async (req, res) => {
  try {
    let { name, phone, tags, notes } = req.body;
    phone = normalizePhone(phone);
    if (!phone)
      return res.status(400).json({ error: "Valid phone number required" });

    const contact = await prisma.contact.upsert({
      where: { workspaceId_phone: { workspaceId: req.workspaceId, phone } },
      update: { name, tags, notes },
      create: { name, phone, tags, notes },
    });
    res.status(201).json(contact);
  } catch (error) {
    res.status(500).json({ error: "Create/Update failed" });
  }
});

app.post("/api/contacts/import", async (req, res) => {
  const { contacts } = req.body;
  if (!Array.isArray(contacts)) {
    return res.status(400).json({ error: "Contacts array is required" });
  }

  let created = 0;
  let updated = 0;
  const errors = [];

  try {
    for (const c of contacts) {
      try {
        const normalizedPhone = normalizePhone(c.phone);
        if (!normalizedPhone) {
          errors.push(`Invalid phone for contact: ${c.name || "Unknown"}`);
          continue;
        }

        const existing = await prisma.contact.findUnique({
          where: { phone: normalizedPhone },
        });

        await prisma.contact.upsert({
          where: { phone: normalizedPhone },
          update: {
            name: c.name || undefined,
            tags: c.tags || undefined,
            notes: c.notes || undefined,
            brokerageNotes: c.brokerageNotes || undefined,
            leadStage: c.leadStage || undefined,
            intentScore: c.intentScore ? Number(c.intentScore) : undefined,
            optInStatus: c.optInStatus || undefined,
            optInMethod: c.optInMethod || undefined,
            optInTimestamp: c.optInTimestamp
              ? new Date(c.optInTimestamp)
              : undefined,
          },
          create: {
            name: c.name || "Unknown",
            phone: normalizedPhone,
            tags: c.tags || [],
            notes: c.notes || "",
            brokerageNotes: c.brokerageNotes || "",
            leadStage: c.leadStage || "NEW",
            intentScore: c.intentScore ? Number(c.intentScore) : 0,
            optInStatus: c.optInStatus || "unknown",
            optInMethod: c.optInMethod || null,
            optInTimestamp: c.optInTimestamp
              ? new Date(c.optInTimestamp)
              : null,
          },
        });

        if (existing) updated++;
        else created++;
      } catch (err) {
        errors.push(`Failed to import ${c.phone}: ${err.message}`);
      }
    }

    await logAction("CONTACT_IMPORT", "Contact", null, {
      count: contacts.length,
      created,
      updated,
      errors: errors.length > 0 ? errors.length : 0,
    });

    res.json({
      success: true,
      processed: contacts.length,
      created,
      updated,
      errors: errors.length > 0 ? errors : undefined,
    });
  } catch (error) {
    res.status(500).json({ error: "Bulk import failed" });
  }
});

// ============================================
// Blocklist API
// ============================================

app.get("/api/contacts/blocklist", async (req, res) => {
  try {
    const blockedContacts = await prisma.contact.findMany({
      where: { isBlocklisted: true },
      orderBy: { updatedAt: "desc" },
    });
    res.json(blockedContacts);
  } catch (error) {
    res.status(500).json({ error: "Failed to fetch blocklist" });
  }
});

app.post("/api/contacts/:id/block", async (req, res) => {
  try {
    const { id } = req.params;
    const contact = await prisma.contact.update({
      where: { id },
      data: {
        isBlocklisted: true,
        optInStatus: "opted_out",
        optOutReason: "meta_block",
        optOutTimestamp: new Date(),
      },
    });
    await logAction("CONTACT_BLOCKED", "Contact", id, { phone: contact.phone });

    // Emit socket event for real-time updates
    io.emit("contact_blocked", { contactId: id, phone: contact.phone });

    res.json({ success: true, contact });
  } catch (error) {
    console.error("Block error:", error);
    res.status(500).json({ error: "Failed to block contact" });
  }
});

app.post("/api/contacts/:id/unblock", async (req, res) => {
  try {
    const { id } = req.params;
    const contact = await prisma.contact.update({
      where: { id },
      data: {
        isBlocklisted: false,
        optInStatus: "unknown",
        optOutReason: null,
        optOutTimestamp: null,
      },
    });
    await logAction("CONTACT_UNBLOCKED", "Contact", id, {
      phone: contact.phone,
    });

    // Emit socket event for real-time updates
    io.emit("contact_unblocked", { contactId: id, phone: contact.phone });

    res.json({ success: true, contact });
  } catch (error) {
    console.error("Unblock error:", error);
    res.status(500).json({ error: "Failed to unblock contact" });
  }
});

// ============================================
// Segments API
// ============================================

app.get("/api/segments", async (req, res) => {
  try {
    const segments = await prisma.segment.findMany({
      orderBy: { createdAt: "desc" },
    });
    res.json(segments);
  } catch (error) {
    res.status(500).json({ error: "Fetch failed" });
  }
});

app.post("/api/segments", async (req, res) => {
  try {
    const { name, description, filters } = req.body;
    const segment = await prisma.segment.create({
      data: { name, description, filters },
    });
    await logAction("SEGMENT_CREATE", "Segment", segment.id, { name });
    res.status(201).json(segment);
  } catch (error) {
    res.status(500).json({ error: "Create failed" });
  }
});

app.get("/api/segments/:id/contacts", async (req, res) => {
  try {
    const segment = await prisma.segment.findUnique({
      where: { id: req.params.id },
    });
    if (!segment) return res.status(404).json({ error: "Segment not found" });

    const { tags } = segment.filters || {};

    // Build filter query
    let where = {};
    if (tags && Array.isArray(tags) && tags.length > 0) {
      where.tags = {
        array_contains: tags, // Note: Prisma has different ways to handle Json array filters depending on DB
      };
    }

    // For demo purposes, we'll implement a simple filter
    // If using PostgreSQL, array_contains works. If using SQLite, it's different.
    // The schema says postgresql, so we should use valid Prisma PG filters.

    const contacts = await prisma.contact.findMany();
    const filtered = contacts.filter((c) => {
      if (!tags || tags.length === 0) return true;
      const contactTags = Array.isArray(c.tags)
        ? c.tags
        : JSON.parse(c.tags || "[]");
      return tags.every((t) => contactTags.includes(t));
    });

    res.json(filtered);
  } catch (error) {
    console.error("Filter error:", error);
    res.status(500).json({ error: "Failed to fetch segment contacts" });
  }
});

app.delete("/api/contacts/:id", async (req, res) => {
  try {
    await prisma.contact.delete({ where: { id: req.params.id } });
    res.status(204).send();
  } catch (error) {
    res.status(500).json({ error: "Delete failed" });
  }
});

// ============================================
// Templates API
// ============================================

app.get("/api/templates", async (req, res) => {
  try {
    const activeWabas = (
      await prisma.account.findMany({
        where: { isArchived: false, isActive: true },
        select: { wabaId: true },
      })
    ).map((a) => a.wabaId);
    const templates = await prisma.template.findMany({
      where: {
        OR: [{ wabaId: { in: activeWabas.filter(Boolean) } }, { wabaId: null }],
        isArchived: false,
      },
    });
    res.json(templates);
  } catch (error) {
    res.status(500).json({ error: "Fetch failed" });
  }
});

app.post("/api/templates", async (req, res) => {
  try {
    const template = await prisma.template.create({
      data: { ...req.body, status: TEMPLATE_STATUS.DRAFT },
    });
    res.status(201).json(template);
  } catch (error) {
    res.status(500).json({ error: "Create failed" });
  }
});

app.put("/api/templates/:id", async (req, res) => {
  try {
    const template = await prisma.template.update({
      where: { id: req.params.id },
      data: req.body,
    });
    res.json(template);
  } catch (error) {
    res.status(500).json({ error: "Update failed" });
  }
});

// ============================================
// Meta Media Upload Helper
// ============================================

/**
 * Uploads a file to Meta's Resumable Upload API for Templates.
 * Requires the App ID and a specific upload session.
 */
/**
 * Uploads a file (buffer or local path) to Meta's Resumable API for template samples.
 * Returns the session handle 'h'.
 */
async function uploadMediaToMeta(source, accessToken, appId) {
  try {
    let fileContent;
    let fileName = "sample_media";
    let mimeType = "application/octet-stream";

    if (Buffer.isBuffer(source)) {
      fileContent = source;
    } else if (
      typeof source === "string" &&
      (source.startsWith("http") || source.startsWith("https"))
    ) {
      const res = await fetch(source);
      if (!res.ok)
        throw new Error(`Failed to fetch remote media: ${res.statusText}`);
      fileContent = Buffer.from(await res.arrayBuffer());
      fileName = source.split("/").pop() || fileName;
      mimeType = res.headers.get("content-type") || mimeType;
    } else {
      fileContent = fs.readFileSync(source);
      fileName = path.basename(source);
      const ext = path.extname(source).toLowerCase();
      mimeType =
        ext === ".png"
          ? "image/png"
          : ext === ".jpg" || ext === ".jpeg"
            ? "image/jpeg"
            : ext === ".mp4"
              ? "video/mp4"
              : "application/pdf";
    }

    // 1. Create Upload Session
    const sessionRes = await fetchWithTimeout(
      `${META_API_BASE_URL}/${META_API_VERSION}/${appId}/uploads?file_length=${fileContent.length}&file_type=${mimeType}`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    );
    const sessionData = await sessionRes.json();
    if (!sessionRes.ok)
      throw new Error(
        sessionData.error?.message || "Failed to create upload session",
      );

    const sessionId = sessionData.id;

    // 2. Upload Content
    const uploadRes = await fetchWithTimeout(
      `${META_API_BASE_URL}/${META_API_VERSION}/${sessionId}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          file_offset: "0",
          "Content-Type": "application/octet-stream",
        },
        body: fileContent,
      },
    );
    const uploadData = await uploadRes.json();
    if (!uploadRes.ok)
      throw new Error(
        uploadData.error?.message || "Failed to upload media content",
      );

    return uploadData.h; // The handle
  } catch (error) {
    console.error("❌ Meta Resumable Upload Failed:", error.message);
    throw error;
  }
}

/**
 * Uploads a file to Meta's Media API for use in direct messages.
 * Returns the media ID.
 */
/**
 * Uploads a file (from multer or a remote URL) to Meta's Media API for direct messages.
 * Returns the media ID.
 */
async function uploadMessageMediaToMeta(source, accessToken, phoneNumberId) {
  try {
    const formData = new FormData();
    let fileContent;
    let fileName = "broadcast_media";
    let mimeType = "application/octet-stream";

    if (source && typeof source === "object" && source.buffer) {
      // Multer memory file
      fileContent = source.buffer;
      fileName = source.originalname;
      mimeType = source.mimetype;
    } else if (
      typeof source === "string" &&
      (source.startsWith("http") || source.startsWith("https"))
    ) {
      // Remote URL
      const res = await fetch(source);
      if (!res.ok)
        throw new Error(`Failed to fetch remote media: ${res.statusText}`);
      fileContent = Buffer.from(await res.arrayBuffer());
      fileName = source.split("/").pop() || fileName;
      mimeType = res.headers.get("content-type") || mimeType;
    } else if (source && source.path) {
      // Multer disk file (fallback)
      fileContent = fs.readFileSync(source.path);
      fileName = source.originalname;
      mimeType = source.mimetype;
    } else {
      throw new Error("Invalid media source for Meta upload");
    }

    const blob = new Blob([fileContent], { type: mimeType });
    formData.append("file", blob, fileName);
    formData.append("messaging_product", "whatsapp");

    const response = await fetchWithTimeout(
      `${META_API_BASE_URL}/${META_API_VERSION}/${phoneNumberId}/media`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}` },
        body: formData,
      },
    );

    const data = await response.json();
    if (!response.ok)
      throw new Error(data.error?.message || "Meta Media Upload Failed");

    return data.id;
  } catch (error) {
    console.error("❌ Message Media Upload Failed:", error.message);
    throw error;
  }
}

app.post("/api/templates/:id/submit", async (req, res) => {
  try {
    const appId = process.env.META_APP_ID;
    if (!appId)
      return res.status(400).json({ error: "META_APP_ID missing in .env" });

    const sourceTemplate = await prisma.template.findUnique({
      where: { id: req.params.id },
    });
    const activeAccounts = await prisma.account.findMany({
      where: { isActive: true, isArchived: false },
    });
    if (!sourceTemplate || activeAccounts.length === 0)
      return res
        .status(400)
        .json({ error: "Invalid state: No active accounts found" });

    // Construct components...
    const getVarNums = (text) =>
      text
        ? [
            ...new Set([...text.matchAll(/\{\{(\d+)\}\}/g)].map((m) => m[1])),
          ].sort((a, b) => Number(a) - Number(b))
        : [];
    const allVars = Array.isArray(sourceTemplate.variables)
      ? sourceTemplate.variables
      : [];
    const getSample = (num) =>
      allVars.find((v) => String(v.num) === String(num))?.sample || "sample";

    const bodyVars = getVarNums(sourceTemplate.body);
    const bodyComp = { type: "BODY", text: sourceTemplate.body };
    if (bodyVars.length > 0)
      bodyComp.example = { body_text: [bodyVars.map(getSample)] };
    const components = [bodyComp];

    // Handle Media Header
    let mediaHandle = null;
    if (sourceTemplate.headerType !== "TEXT" && sourceTemplate.mediaUrl) {
      console.log(
        `📤 Uploading media to Meta for template approval: ${sourceTemplate.mediaUrl}`,
      );
      mediaHandle = await uploadMediaToMeta(
        sourceTemplate.mediaUrl,
        activeAccounts[0].accessToken,
        appId,
      );

      const headerComp = {
        type: "HEADER",
        format: sourceTemplate.headerType,
      };

      if (mediaHandle) {
        headerComp.example = { header_handle: [mediaHandle] };
      } else if (sourceTemplate.mediaUrl) {
        // Fallback to URL if it's not local or upload failed but we want to try anyway
        headerComp.example = { header_handle: [sourceTemplate.mediaUrl] };
      }

      components.unshift(headerComp);
    } else if (sourceTemplate.header) {
      const headerVars = getVarNums(sourceTemplate.header);
      const headerComp = {
        type: "HEADER",
        format: "TEXT",
        text: sourceTemplate.header,
      };
      if (headerVars.length > 0)
        headerComp.example = { header_text: headerVars.map(getSample) };
      components.unshift(headerComp);
    }
    if (sourceTemplate.footer && sourceTemplate.category !== "AUTHENTICATION")
      components.push({ type: "FOOTER", text: sourceTemplate.footer });

    // Handle Limited Time Offer (Marketing only)
    if (
      sourceTemplate.category === "MARKETING" &&
      sourceTemplate.limitedTimeOffer
    ) {
      components.push({
        type: "LIMITED_TIME_OFFER",
        limited_time_offer:
          typeof sourceTemplate.limitedTimeOffer === "string"
            ? JSON.parse(sourceTemplate.limitedTimeOffer)
            : sourceTemplate.limitedTimeOffer,
      });
    }

    if (sourceTemplate.buttons) {
      const isAuth = sourceTemplate.category === "AUTHENTICATION";
      const buttons = (
        Array.isArray(sourceTemplate.buttons) ? sourceTemplate.buttons : []
      )
        .map((b) => {
          if (b.type === "QUICK_REPLY")
            return { type: "QUICK_REPLY", text: b.text };
          if (b.type === "URL")
            return {
              type: "URL",
              text: b.text,
              url: b.url || "https://example.com",
            };
          if (b.type === "PHONE_NUMBER")
            return {
              type: "PHONE_NUMBER",
              text: b.text,
              phone_number: b.phone_number || "+1234567890",
            };
          if (b.type === "OTP") {
            return {
              type: "OTP",
              otp_type: b.otp_type || "COPY_CODE",
              text:
                b.text || (b.otp_type === "ONE_TAP" ? "Autofill" : "Copy Code"),
              ...(b.otp_type === "ONE_TAP"
                ? {
                    autofill_text: b.autofill_text || "Autofill",
                    package_name: b.package_name || "com.example.app",
                    signature_hash: b.signature_hash || "hash",
                  }
                : {}),
            };
          }
          if (b.type === "COPY_CODE") {
            return {
              type: "COPY_CODE",
              example: b.example || "COUPON20",
            };
          }
          if (b.type === "CATALOG") {
            return { type: "CATALOG", text: b.text || "View Catalog" };
          }
          return null;
        })
        .filter(Boolean);

      if (buttons.length > 0) {
        // Special case for Authentication: subtype must be OTP
        if (isAuth) {
          components.push({ type: "BUTTONS", buttons });
        } else {
          components.push({ type: "BUTTONS", buttons });
        }
      }
    }

    // Special handling for Authentication Category (Body must be very specific)
    if (sourceTemplate.category === "AUTHENTICATION") {
      // Body index 1 is reserved for the code
      const authBody = components.find((c) => c.type === "BODY");
      if (authBody) {
        authBody.add_security_disclaimer = true;
      }
    }

    const uniqueWabas = [...new Set(activeAccounts.map((a) => a.wabaId))];
    const results = [];
    const errors = [];

    for (const wabaId of uniqueWabas) {
      const account = activeAccounts.find((a) => a.wabaId === wabaId);
      try {
        const response = await fetchWithTimeout(
          `${META_API_BASE_URL}/${META_API_VERSION}/${wabaId}/message_templates`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${account.accessToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              name: sourceTemplate.name,
              category: sourceTemplate.category,
              language: sourceTemplate.language || DEFAULT_TEMPLATE_LANGUAGE,
              components,
            }),
          },
        );
        const data = await response.json();

        if (!response.ok || data.error) {
          console.error(
            `❌ Meta Template Submission Failed for WABA ${wabaId}:`,
            data.error?.message || "Unknown error",
          );
          errors.push(
            `WABA ${wabaId}: ${data.error?.message || "Unknown error"}`,
          );
          continue;
        }

        let status = (data.status || "pending").toLowerCase();
        if (status.includes("pending")) status = TEMPLATE_STATUS.PENDING;
        else if (status.includes("approved")) status = TEMPLATE_STATUS.APPROVED;

        await prisma.template.upsert({
          where: { metaTemplateId: data.id },
          update: { status, wabaId, isArchived: false },
          create: {
            ...sourceTemplate,
            id: undefined,
            metaTemplateId: data.id,
            wabaId,
            status,
            isArchived: false,
          },
        });
        results.push(wabaId);
      } catch (err) {
        console.error(
          `❌ Submission fetch error for WABA ${wabaId}:`,
          err.message,
        );
        errors.push(`WABA ${wabaId}: ${err.message}`);
      }
    }

    if (results.length === 0) {
      return res.status(400).json({
        error: "Submission failed for all accounts",
        details: errors,
      });
    }

    if (results.length > 0 && !sourceTemplate.wabaId) {
      await prisma.template.update({
        where: { id: sourceTemplate.id },
        data: { isArchived: true },
      });
    }
    res.json({ success: true, submittedTo: results });
  } catch (error) {
    res.status(500).json({ error: "Submission failed" });
  }
});

// ============================================
// Broadcasts API
// ============================================

app.put("/api/broadcasts/:id/pause", async (req, res) => {
  try {
    const broadcast = await prisma.broadcast.update({
      where: { id: req.params.id },
      data: { isPaused: true, stopReason: "Manually paused by user" },
    });
    res.json(broadcast);
  } catch (error) {
    res.status(500).json({ error: "Failed to pause broadcast" });
  }
});

app.put("/api/broadcasts/:id/resume", async (req, res) => {
  try {
    const broadcast = await prisma.broadcast.update({
      where: { id: req.params.id },
      data: { isPaused: false, stopReason: null },
    });
    res.json(broadcast);
  } catch (error) {
    res.status(500).json({ error: "Failed to resume broadcast" });
  }
});

app.put("/api/broadcasts/:id/cancel", async (req, res) => {
  try {
    const broadcast = await prisma.broadcast.update({
      where: { id: req.params.id },
      data: {
        status: "cancelled",
        isPaused: false,
        stopReason: "Manually cancelled by user",
      },
    });
    res.json(broadcast);
  } catch (error) {
    res.status(500).json({ error: "Failed to cancel broadcast" });
  }
});

app.get("/api/broadcasts/:id", async (req, res) => {
  try {
    const broadcast = await prisma.broadcast.findUnique({
      where: { id: req.params.id },
      include: {
        account: { select: { id: true, displayName: true, displayPhoneNumber: true, phoneNumberId: true, qualityRating: true } },
        template: true,
        messages: {
          include: { contact: true },
          orderBy: { sentAt: "desc" },
        },
      },
    });

    if (!broadcast) {
      return res.status(404).json({ error: "Broadcast not found" });
    }

    // Aggregated stats (Cumulative Logic)
    const stats = {
      total: broadcast.contactIds.length,
      queued: broadcast.messages.filter((m) => m.status === "queued").length,
      sent: broadcast.messages.filter(
        (m) => !["queued", "failed"].includes(m.status),
      ).length,
      delivered: broadcast.messages.filter((m) =>
        ["delivered", "read"].includes(m.status),
      ).length,
      read: broadcast.messages.filter((m) => m.status === "read").length,
      failed: broadcast.messages.filter((m) => m.status === "failed").length,
    };

    // Calculate professional metrics
    const metrics = {
      deliveryRate:
        stats.sent > 0 ? Math.round((stats.delivered / stats.sent) * 100) : 0,
      readRate:
        stats.delivered > 0
          ? Math.round((stats.read / stats.delivered) * 100)
          : 0,
      engagementRate:
        stats.sent > 0 ? Math.round((stats.read / stats.sent) * 100) : 0,
      failureRate:
        stats.total > 0 ? Math.round((stats.failed / stats.total) * 100) : 0,
      estimatedCost: (stats.total * 0.015).toFixed(2), // Production mock cost
    };

    res.json({
      ...broadcast,
      account: sanitizeAccount(broadcast.account),
      stats,
      metrics,
    });
  } catch (error) {
    console.error("Fetch detail failed:", error);
    res.status(500).json({ error: "Fetch failed" });
  }
});

app.get("/api/broadcasts", async (req, res) => {
  try {
    const broadcasts = await prisma.broadcast.findMany({
      include: { account: true, template: true },
      orderBy: { createdAt: "desc" },
    });
    res.json(
      broadcasts.map((b) => ({ ...b, account: sanitizeAccount(b.account) })),
    );
  } catch (error) {
    res.status(500).json({ error: "Fetch failed" });
  }
});

app.post("/api/broadcasts", broadcastLimiter, async (req, res) => {
  const { correlationId } = req;
  try {
    const {
      templateId,
      contactIds,
      variableValues = {},
      campaignName,
    } = req.body;

    // ── Input validation ───────────────────────────────────────────
    if (!templateId || !Array.isArray(contactIds) || contactIds.length === 0) {
      return res.status(400).json({
        error: "templateId and a non-empty contactIds array are required.",
      });
    }

    const ownedCount = await prisma.contact.count({ where: { id: { in: contactIds } } });
    if (ownedCount !== new Set(contactIds).size) {
      return res.status(400).json({ error: "Some recipients do not exist in this workspace." });
    }
    // Opted-out and blocked contacts are never messaged.
    const blocked = await prisma.contact.count({ where: { id: { in: contactIds }, OR: [{ optInStatus: "opted_out" }, { isBlocklisted: true }] } });
    if (blocked) {
      return res.status(400).json({ error: `${blocked} recipient(s) opted out or are blocked. Remove them and try again.` });
    }

    // ── Load all active accounts ───────────────────────────────────
    const activeAccounts = await prisma.account.findMany({
      where: { isActive: true, isArchived: false },
    });
    if (activeAccounts.length === 0) {
      return res.status(400).json({
        error:
          "No active accounts found. Enable at least one account before broadcasting.",
      });
    }

    const template = await prisma.template.findUnique({
      where: { id: templateId },
    });
    if (!template)
      return res.status(400).json({ error: "Template not found." });
    if (template.status !== "approved") {
      return res
        .status(400)
        .json({ error: "Only approved templates can be broadcast." });
    }

    // ── Inject tier limits from DB / Meta health data ──────────────
    // We use the stored qualityRating to infer tier — real tier data is on AccountHealth page.
    // accounts need a tierLimit property for the engine; we default to TIER_1K if unknown.
    const accountsWithTier = activeAccounts.map((acc) => ({
      ...acc,
      // Use stored tier from account model if present, else conservative default
      tierLimit: TIER_LIMITS[acc.messagingLimitTier] ?? TIER_LIMITS["TIER_1K"],
    }));

    // ── Validate total capacity before creating any DB records ─────
    const totalCapacity = accountsWithTier.reduce(
      (sum, a) => (a.tierLimit === Infinity ? Infinity : sum + a.tierLimit),
      0,
    );
    if (totalCapacity !== Infinity && contactIds.length > totalCapacity) {
      return res.status(400).json({
        error: `Contact count (${contactIds.length}) exceeds combined tier limit (${totalCapacity}). Reduce recipients or upgrade account tiers.`,
        combinedLimit: totalCapacity,
      });
    }

    // ── Create the Broadcast record (use first account as primary for FK) ──
    const broadcast = await prisma.broadcast.create({
      data: {
        accountId: activeAccounts[0].id,
        templateId,
        contactIds,
        status: BROADCAST_STATUS.SENDING,
        results: { campaignName: campaignName || null },
        correlationId,
      },
      include: { account: true, template: true },
    });

    await logAction("BROADCAST_START", "Broadcast", broadcast.id, {
      contactCount: contactIds.length,
      templateName: template.name,
      accountCount: activeAccounts.length,
      campaignName,
      correlationId,
    });

    // Respond immediately — engine runs in background
    res.json({ ...broadcast, account: sanitizeAccount(broadcast.account) });

    // ── Enqueue broadcast job ────────────────────────
    await broadcastQueue.add(`broadcast-${broadcast.id}`, {
      broadcastId: broadcast.id,
      contactIds,
      template,
      variableValues,
      account: accountsWithTier[0],
      accounts: accountsWithTier,
      campaignName,
      correlationId,
    });
  } catch (error) {
    return sendError(res, error, "Broadcast initiation failed", 500, {
      correlationId,
    });
  }
});

// Accounts API
// ============================================

app.get("/api/accounts", async (req, res) => {
  const { correlationId } = req;
  try {
    const accounts = await prisma.account.findMany({
      where: { isArchived: false },
      orderBy: { createdAt: "desc" },
    });
    if (!Array.isArray(accounts)) return sendSuccess(res, []);
    return sendSuccess(res, accounts.map(sanitizeAccount));
  } catch (error) {
    return sendError(res, error, "Failed to fetch accounts", 500, {
      correlationId,
    });
  }
});

// Inbox API
// ============================================

// Inbox routes live in modules/messaging/inbox.routes.js

// Webhook Management API
// ============================================

app.get("/api/webhook-settings", async (req, res) => {
  try {
    let settings = await prisma.webhookSetting.findFirst();
    if (!settings) {
      settings = await prisma.webhookSetting.create({
        data: {
          url: `${API_URL()}/api/webhooks`,
          verifyToken: crypto.randomBytes(16).toString("hex"),
          isActive: true,
        },
      });
    }
    res.json(settings);
  } catch (error) {
    res.status(500).json({ error: "Fetch failed" });
  }
});

app.post("/api/webhook-settings", async (req, res) => {
  try {
    // The callback URL and verify token are platform-controlled; tenants cannot redirect webhooks.
    const { subscriptions, isActive } = req.body;
    let settings = await prisma.webhookSetting.findFirst();

    const data = {
      url: `${API_URL()}/api/webhooks`,
      subscriptions: typeof subscriptions === "string" ? subscriptions.slice(0, 200) : undefined,
      isActive: typeof isActive === "boolean" ? isActive : undefined,
      lastSyncAt: new Date(),
    };

    if (settings) {
      settings = await prisma.webhookSetting.update({
        where: { id: settings.id },
        data,
      });
    } else {
      settings = await prisma.webhookSetting.create({ data: { ...data, verifyToken: crypto.randomBytes(16).toString("hex") } });
    }

    res.json(settings);
  } catch (error) {
    return sendError(res, error, "Could not save webhook settings", 500, { correlationId: req.correlationId });
  }
});

/**
 * Subscribe this workspace's WhatsApp Business Accounts to the platform's Meta app so their
 * messages reach our webhook. The app-level callback URL is configured once by the platform
 * operator (see docs/DEPLOYMENT.md), never by a tenant.
 */
app.post("/api/webhook-settings/meta-sync", async (req, res) => {
  try {
    if (!process.env.META_APP_SECRET) {
      return res.status(503).json({ error: "The WhatsApp webhook is not configured on the server yet (META_APP_SECRET)." });
    }
    io.emit("sync_status", { status: "processing", message: "Subscribing your WhatsApp accounts..." });
    const activeAccounts = await prisma.account.findMany({ where: { isActive: true, isArchived: false, NOT: { accountMode: "DEMO" } } });
    const results = [];
    for (const acc of activeAccounts) {
      if (!acc.wabaId) { results.push({ accountId: acc.id, ok: false, error: "Missing WABA id" }); continue; }
      const r = await fetchWithTimeout(`${META_API_BASE_URL}/${META_API_VERSION}/${acc.wabaId}/subscribed_apps`, {
        method: "POST", headers: { Authorization: `Bearer ${acc.accessToken}` },
      }, 15000);
      const d = await r.json().catch(() => ({}));
      results.push({ accountId: acc.id, ok: r.ok, error: r.ok ? null : d.error?.message || `HTTP ${r.status}` });
    }
    const failed = results.filter((r) => !r.ok);
    const settings = await prisma.webhookSetting.findFirst();
    if (settings) {
      await prisma.webhookSetting.update({
        where: { id: settings.id },
        data: { lastSyncAt: new Date(), metaStatus: failed.length ? "sync_failed" : "synchronized", metaError: failed[0]?.error || null },
      });
    }
    io.emit("sync_status", { status: failed.length ? "error" : "success", message: failed.length ? `${failed.length} account(s) could not be subscribed` : "Your WhatsApp accounts are subscribed." });
    res.status(failed.length ? 502 : 200).json({ success: !failed.length, results });
  } catch (error) {
    return sendError(res, error, "Meta sync failed", 500, { correlationId: req.correlationId });
  }
});

/** Checks that this server's own webhook endpoint answers Meta's verification handshake. */
app.post("/api/webhook-settings/test", async (req, res) => {
  try {
    const settings = await prisma.webhookSetting.findFirst();
    if (!settings?.verifyToken) return res.status(400).json({ error: "Save webhook settings first" });
    const challenge = crypto.randomBytes(8).toString("hex");
    const url = `${API_URL()}/api/webhooks?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(settings.verifyToken)}&hub.challenge=${challenge}`;
    const response = await fetchWithTimeout(url, { redirect: "error" }, 15000);
    const ok = response.ok && (await response.text()) === challenge;
    await prisma.webhookSetting.update({ where: { id: settings.id }, data: { healthStatus: ok ? "healthy" : "failing" } });
    if (ok) return res.json({ success: true, message: "Webhook endpoint verified." });
    res.status(400).json({ success: false, message: "The webhook endpoint did not return the expected challenge." });
  } catch (error) {
    res.status(502).json({ success: false, message: "Could not reach the webhook endpoint." });
  }
});

// System & Analytics API
// ============================================

app.get("/api/system/health", async (req, res) => {
  const { correlationId } = req;
  try {
    const settings = await prisma.webhookSetting.findFirst();
    const activeAccountsCount = await prisma.account.count({
      where: { isActive: true, isArchived: false },
    });

    let status = "unknown";
    let details = "";

    if (!settings) {
      status = "INITIALIZING";
      details = "Webhook settings not configured.";
    } else if (settings.healthStatus !== "healthy") {
      status = "WEBHOOK_FAIL";
      details = "Webhook connection is failing. Check callback URL.";
    } else if (activeAccountsCount === 0) {
      status = "NO_ACCOUNTS";
      details =
        "Webhook is healthy, but no active WhatsApp accounts are connected.";
    } else {
      status = "READY";
      details = `System is fully operational with ${activeAccountsCount} active account(s).`;
    }

    res.json({
      status,
      details,
      webhook: {
        url: settings?.url || null,
        health: settings?.healthStatus || "unknown",
      },
      accounts: {
        active: activeAccountsCount,
      },
      timestamp: new Date(),
      correlationId,
    });
  } catch (error) {
    return sendError(res, error, "System health check failed", 500, {
      correlationId,
    });
  }
});

app.get("/api/stats/broadcast-activity", async (req, res) => {
  const { correlationId } = req;
  try {
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

    const broadcasts = await prisma.broadcast.findMany({
      where: {
        sentAt: { gte: sevenDaysAgo },
      },
      select: {
        sentAt: true,
        messages: { select: { id: true } },
      },
    });

    // Map to days of week
    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const activityMap = {};

    // Initialize last 7 days
    for (let i = 0; i < 7; i++) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const dayName = days[d.getDay()];
      activityMap[dayName] = 0;
    }

    broadcasts.forEach((b) => {
      if (!b.sentAt) return;
      const dayName = days[new Date(b.sentAt).getDay()];
      if (activityMap[dayName] !== undefined) {
        activityMap[dayName] += b.messages.length;
      }
    });

    const data = Object.entries(activityMap)
      .map(([name, sent]) => ({ name, sent }))
      .reverse(); // Chronological order

    res.json(data);
  } catch (error) {
    return sendError(res, error, "Failed to fetch activity stats", 500, {
      correlationId,
    });
  }
});

// Webhooks
// ============================================

// Meta webhook verification handshake (platform token or a workspace's token).
app.get("/api/webhooks", async (req, res) => {
  const mode = req.query["hub.mode"];
  const token = String(req.query["hub.verify_token"] || "");
  const challenge = String(req.query["hub.challenge"] || "");
  if (mode !== "subscribe" || token.length < 16) return res.sendStatus(403);
  const platformOk = process.env.WEBHOOK_VERIFY_TOKEN && token === process.env.WEBHOOK_VERIFY_TOKEN;
  const settings = platformOk ? null : await basePrisma.webhookSetting.findFirst({ where: { verifyToken: token } });
  if (platformOk || settings) return res.status(200).type("text/plain").send(challenge.slice(0, 200));
  res.sendStatus(403);
});

/**
 * Meta webhook receiver. Signature is verified on the raw body; each change is routed to the
 * owning workspace and processed inside that tenant's context. Processing is idempotent on the
 * Meta message id, so Meta's retries are safe.
 */
app.post("/api/webhooks", async (req, res) => {
  if (!process.env.META_APP_SECRET) {
    logger.warn("[Webhook] META_APP_SECRET not configured: rejecting webhook");
    return res.status(503).send("Webhook not configured");
  }
  if (!verifyHmacSha256(req.rawBody, req.headers["x-hub-signature-256"], process.env.META_APP_SECRET)) {
    logger.warn("[Webhook] Rejected invalid signature", { ip: req.ip });
    return res.status(401).send("Invalid signature");
  }
  const body = req.body || {};
  try {
    if (body.object === "page") {
      for (const entry of body.entry || []) {
        for (const change of entry.changes || []) {
          if (change.field === "leadgen") await handleLeadgenChange(change.value);
        }
      }
      return res.sendStatus(200);
    }
    if (body.object !== "whatsapp_business_account") return res.sendStatus(200);

    for (const entry of body.entry || []) {
      for (const change of entry.changes || []) {
        const { value = {}, field } = change;
        const phoneNumberId = value.metadata?.phone_number_id;
        const account = phoneNumberId
          ? await basePrisma.account.findUnique({ where: { phoneNumberId } })
          : null;

        if (field === "phone_number_quality_update") {
          const target = account || (value.display_phone_number
            ? await basePrisma.account.findFirst({ where: { displayPhoneNumber: value.display_phone_number } })
            : null);
          if (target) {
            const newQuality = value.current_limit ? value.event : value.quality || "UNKNOWN";
            await runAsTenant(target.workspaceId, async () => {
              await prisma.account.update({ where: { id: target.id }, data: { qualityRating: newQuality } });
              await logAction("ACCOUNT_QUALITY_UPDATE", "Account", target.id, { newQuality, event: value.event });
              io.emit("account_health_updated", { accountId: target.id, qualityRating: newQuality, event: value.event });
            });
          }
          continue;
        }

        if (!account) {
          logger.warn("[Webhook] No account for phone_number_id; ignoring change");
          continue;
        }

        await runAsTenant(account.workspaceId, async () => {
          const STATUS_LEVELS = { failed: -1, sent: 1, delivered: 2, read: 3 };
          for (const statusObj of value.statuses || []) {
            const messageLog = await prisma.messageLog.findUnique({ where: { metaMessageId: statusObj.id } });
            if (messageLog) {
              const cur = STATUS_LEVELS[messageLog.status] || 0;
              const next = STATUS_LEVELS[statusObj.status] || 0;
              if (next > cur || statusObj.status === "failed") {
                await prisma.messageLog.update({
                  where: { id: messageLog.id },
                  data: { status: statusObj.status, error: statusObj.status === "failed" ? statusObj.errors?.[0]?.title || "Failed" : undefined },
                });
              }
              io.emit("message_status_update", { messageId: messageLog.id, broadcastId: messageLog.broadcastId, status: statusObj.status });
            }
            await processStatus(statusObj);
          }

          for (const msg of value.messages || []) {
            const profileName = value.contacts?.find((c) => c.wa_id === msg.from)?.profile?.name || value.contacts?.[0]?.profile?.name;
            const result = await processInboundMessage({ account, msg, profileName });
            if (result.duplicate || !result.contact) continue;
            const workspace = await basePrisma.workspace.findUnique({ where: { id: account.workspaceId }, select: { settings: true } });
            // AI auto-reply is opt-in per workspace (off by default); humans reply otherwise.
            if (workspace?.settings?.aiAutoReply === true && result.contact.optInStatus !== "opted_out") {
              await incomingMessageQueue.add(`msg-${msg.id}`, {
                workspaceId: account.workspaceId,
                payload: { body: result.message.body, mediaUrl: result.message.mediaUrl, type: msg.type, metaId: msg.id },
                contactId: result.contact.id,
                accountId: account.id,
                correlationId: req.correlationId,
              }, { jobId: `msg-${msg.id}` });
            }
          }
        });
      }
    }
    res.sendStatus(200);
  } catch (error) {
    logger.error("Webhook processing failed", { correlationId: req.correlationId, persist: false }, error);
    // 500 makes Meta retry; processing is idempotent.
    res.sendStatus(500);
  }
});

app.use((req, res) => {
  res.status(404).json({ error: "Not found", correlationId: req.correlationId });
});

app.use(errorHandler);

export { app, httpServer };

if (process.env.NODE_ENV !== "test") {
  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on port ${PORT}`);
  });
}
