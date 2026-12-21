import { state } from '../core/state.js';
import { fetchWithRecovery } from '../core/api.js';
import { render } from './home.js';
import { errorText } from '../core/state.js';
import { recordClientDiagnostic } from '../core/diagnostics.js';

let casesLoadToken = 0;

export async function loadCases() {
  const requestToken = ++casesLoadToken;
  try {
    const response = await fetchWithRecovery('/api/cases', { cache: 'no-store' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    if (requestToken !== casesLoadToken) return;
    state.cases = Array.isArray(payload.cases) ? payload.cases : [];
    render();
  } catch (error) {
    if (requestToken !== casesLoadToken) return;
    recordClientDiagnostic({ level: 'warn', event: 'cases.load_failed', code: error && error.code ? error.code : 'CASES_LOAD_FAILED', message: errorText(error), stage: '/api/cases' });
  }
}
