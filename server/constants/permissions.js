/**
 * RBAC Permission System
 * 
 * Roles are hierarchical: OWNER > ADMIN > MEMBER > VIEWER
 * Each role has a defined set of permissions.
 * 
 * Used by:
 *   - server/middleware/rbac.js (enforcement)
 *   - src/constants/permissions.js (frontend mirror)
 */

export const ROLES = {
  OWNER: 'OWNER',
  ADMIN: 'ADMIN',
  MEMBER: 'MEMBER',
  VIEWER: 'VIEWER',
};

/**
 * Role hierarchy for comparison operations.
 * Higher number = more privileged.
 */
export const ROLE_HIERARCHY = {
  [ROLES.VIEWER]: 0,
  [ROLES.MEMBER]: 1,
  [ROLES.ADMIN]: 2,
  [ROLES.OWNER]: 3,
};

export const PERMISSIONS = {
  // Workspace management
  WORKSPACE_VIEW: 'workspace:view',
  WORKSPACE_EDIT: 'workspace:edit',
  WORKSPACE_DELETE: 'workspace:delete',
  
  // Member management
  MEMBERS_VIEW: 'members:view',
  MEMBERS_MANAGE: 'members:manage',
  
  // WhatsApp Accounts (WABA)
  ACCOUNTS_VIEW: 'accounts:view',
  ACCOUNTS_MANAGE: 'accounts:manage',
  
  // Contacts
  CONTACTS_VIEW: 'contacts:view',
  CONTACTS_MANAGE: 'contacts:manage',
  CONTACTS_DELETE: 'contacts:delete',
  
  // Broadcasts
  BROADCASTS_VIEW: 'broadcasts:view',
  BROADCASTS_MANAGE: 'broadcasts:manage',
  
  // Templates
  TEMPLATES_VIEW: 'templates:view',
  TEMPLATES_MANAGE: 'templates:manage',
  
  // Media
  MEDIA_VIEW: 'media:view',
  MEDIA_MANAGE: 'media:manage',
  
  // Webhooks
  WEBHOOKS_VIEW: 'webhooks:view',
  WEBHOOKS_MANAGE: 'webhooks:manage',

  // Inbox
  INBOX_VIEW: 'inbox:view',
  INBOX_SEND: 'inbox:send',

  // System-level
  SYSTEM_MANAGE: 'system:manage',
  AUDIT_VIEW: 'audit:view',
};

export const ROLE_PERMISSIONS = {
  [ROLES.OWNER]: Object.values(PERMISSIONS),
  [ROLES.ADMIN]: [
    PERMISSIONS.WORKSPACE_VIEW,
    PERMISSIONS.WORKSPACE_EDIT,
    PERMISSIONS.MEMBERS_VIEW,
    PERMISSIONS.MEMBERS_MANAGE,
    PERMISSIONS.ACCOUNTS_VIEW,
    PERMISSIONS.ACCOUNTS_MANAGE,
    PERMISSIONS.CONTACTS_VIEW,
    PERMISSIONS.CONTACTS_MANAGE,
    PERMISSIONS.CONTACTS_DELETE,
    PERMISSIONS.BROADCASTS_VIEW,
    PERMISSIONS.BROADCASTS_MANAGE,
    PERMISSIONS.TEMPLATES_VIEW,
    PERMISSIONS.TEMPLATES_MANAGE,
    PERMISSIONS.MEDIA_VIEW,
    PERMISSIONS.MEDIA_MANAGE,
    PERMISSIONS.WEBHOOKS_VIEW,
    PERMISSIONS.WEBHOOKS_MANAGE,
    PERMISSIONS.INBOX_VIEW,
    PERMISSIONS.INBOX_SEND,
    PERMISSIONS.AUDIT_VIEW,
  ],
  [ROLES.MEMBER]: [
    PERMISSIONS.WORKSPACE_VIEW,
    PERMISSIONS.MEMBERS_VIEW,
    PERMISSIONS.ACCOUNTS_VIEW,
    PERMISSIONS.CONTACTS_VIEW,
    PERMISSIONS.CONTACTS_MANAGE,
    PERMISSIONS.BROADCASTS_VIEW,
    PERMISSIONS.BROADCASTS_MANAGE,
    PERMISSIONS.TEMPLATES_VIEW,
    PERMISSIONS.TEMPLATES_MANAGE,
    PERMISSIONS.MEDIA_VIEW,
    PERMISSIONS.MEDIA_MANAGE,
    PERMISSIONS.INBOX_VIEW,
    PERMISSIONS.INBOX_SEND,
  ],
  [ROLES.VIEWER]: [
    PERMISSIONS.WORKSPACE_VIEW,
    PERMISSIONS.MEMBERS_VIEW,
    PERMISSIONS.ACCOUNTS_VIEW,
    PERMISSIONS.CONTACTS_VIEW,
    PERMISSIONS.BROADCASTS_VIEW,
    PERMISSIONS.TEMPLATES_VIEW,
    PERMISSIONS.MEDIA_VIEW,
    PERMISSIONS.INBOX_VIEW,
  ],
};

/**
 * Check if a role has a specific permission.
 * @param {string} role - One of ROLES values
 * @param {string} permission - One of PERMISSIONS values
 * @returns {boolean}
 */
export const hasPermission = (role, permission) => {
  return ROLE_PERMISSIONS[role]?.includes(permission) || false;
};

/**
 * Check if roleA is equal or higher than roleB in the hierarchy.
 * @param {string} roleA 
 * @param {string} roleB 
 * @returns {boolean}
 */
export const isRoleAtLeast = (roleA, roleB) => {
  return (ROLE_HIERARCHY[roleA] ?? -1) >= (ROLE_HIERARCHY[roleB] ?? -1);
};
