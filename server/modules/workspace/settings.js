/** Workspace-level CRM settings and their defaults. Stored in Workspace.settings (JSON). */
export const DEFAULT_SETTINGS = {
  // Automation (Module E). Hours/days are deliberately conservative defaults.
  newLeadFirstContactHours: 2,      // create a "call new lead" task if not contacted in N hours
  inactiveLeadDays: 7,              // remind about active leads with no activity for N days
  dailySummary: true,
  // AI (Module G). Auto-reply to customers is OFF by default: AI assists humans.
  aiEnabled: true,
  aiAutoReply: false,
  // Messaging
  defaultCountryCode: '91',
};

export function getSettings(workspace) {
  return { ...DEFAULT_SETTINGS, ...(workspace?.settings || {}) };
}
