import { Server } from "socket.io";
import jwt from "jsonwebtoken";
import { basePrisma } from "./db.js";
import { getJwtSecret } from "./config/env.js";
import { getTenantId } from "./context.js";

let server;

export const workspaceRoom = (workspaceId) => `ws:${workspaceId}`;

/** Emit to one workspace's room. Never broadcasts to all clients. */
export function emitToWorkspace(workspaceId, event, payload) {
  if (!server || !workspaceId) return false;
  server.to(workspaceRoom(workspaceId)).emit(event, payload);
  return true;
}

/**
 * Facade used by legacy code that calls `io.emit(...)`. It routes the event to the room of the
 * workspace in the current tenancy context and drops it (with a warning) when there is none,
 * so an event can never leak to other tenants.
 */
const scopedEmitter = {
  emit(event, payload) {
    const workspaceId = getTenantId();
    if (!workspaceId) {
      console.warn(`[socket] dropped "${event}": no tenant context`);
      return false;
    }
    return emitToWorkspace(workspaceId, event, payload);
  },
};

function tokenFromHandshake(socket) {
  const auth = socket.handshake.auth?.token;
  if (auth) return auth;
  const cookie = socket.handshake.headers?.cookie || "";
  const m = cookie.match(/(?:^|;\s*)token=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

export function initSocket(httpServer, options) {
  server = new Server(httpServer, options);
  server.use(async (socket, next) => {
    try {
      const token = tokenFromHandshake(socket);
      if (!token) return next(new Error("unauthorized"));
      const decoded = jwt.verify(token, getJwtSecret(), {
        algorithms: ["HS256"], issuer: "broker-crm", audience: "broker-crm-app",
      });
      const user = await basePrisma.user.findUnique({ where: { id: decoded.id }, select: { id: true, tokenVersion: true } });
      if (!user || user.tokenVersion !== (decoded.v ?? 0)) return next(new Error("unauthorized"));
      const memberships = await basePrisma.membership.findMany({ where: { userId: user.id }, select: { workspaceId: true } });
      socket.data.userId = user.id;
      for (const m of memberships) socket.join(workspaceRoom(m.workspaceId));
      next();
    } catch {
      next(new Error("unauthorized"));
    }
  });
  return scopedEmitter;
}

export function getIO() {
  return scopedEmitter;
}
