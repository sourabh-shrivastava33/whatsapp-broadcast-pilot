/**
 * Background workers: broadcast sending, optional AI auto-replies, and follow-up automation.
 * Imported by index.js unless RUN_WORKERS=false; can also run standalone: `node workers.js`.
 */
import cron from "node-cron";
import "./worker.js";
import "./agentic/worker.js";
import { runAllFollowUpSweeps } from "./modules/automation/followups.js";
import { logger } from "./logger.js";

// Follow-up automation every 15 minutes. Idempotent, so overlapping instances are safe.
cron.schedule("*/15 * * * *", () => {
  runAllFollowUpSweeps().catch((err) => logger.warn("Follow-up sweep failed", { error: err.message }));
});
logger.info("⏰ Follow-up automation scheduled (every 15 min)");
