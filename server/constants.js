// Graph API v26.0 released Jul 2026; override with META_API_VERSION when Meta deprecates it.
export const META_API_VERSION = process.env.META_API_VERSION || "v26.0";
export const META_API_BASE_URL = "https://graph.facebook.com";
export const DEFAULT_TEMPLATE_LANGUAGE = "en_US";

export const TEMPLATE_STATUS = {
  PENDING: "pending",
  APPROVED: "approved",
  REJECTED: "rejected",
  DRAFT: "draft",
};

export const BROADCAST_STATUS = {
  PENDING: "pending",
  SENDING: "sending",
  SENT: "sent",
  FAILED: "failed",
};

export const QUALITY_RATINGS = {
  GREEN: "GREEN",
  YELLOW: "YELLOW",
  RED: "RED",
  UNKNOWN: "UNKNOWN",
};
