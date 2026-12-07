// Read-only access to the credentials this machine already has.
//
// Nothing here writes a credential and nothing here sends one to the client
// page: a key is read, used for one read-only request, and dropped.

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Where the user's own keys live, outside the plugin package. */
export function credentialsPath() {
  const override = process.env.MINIMAX_QUOTA_CREDENTIALS;
  if (override) return override;
  return join(process.env.USERPROFILE ?? homedir(), '.minimax-quota', 'credentials.json');
}

/** Read the optional credential file the user configured for the dashboard. */
export function readCredentials() {
  const path = credentialsPath();
  try {
    if (!existsSync(path)) return {};
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** A trimmed string value from a credential record, or '' when it is absent. */
export function credentialText(record, key) {
  const value = record?.[key];
  return typeof value === 'string' ? value.trim() : '';
}

export function readMPlanAuthorization() {
  const credentials = readCredentials();
  const { minimaxMPlanRegion: region = 'cn' } = credentials;
  return {
    key: credentialText(credentials, 'minimaxMPlan'),
    region,
  };
}
