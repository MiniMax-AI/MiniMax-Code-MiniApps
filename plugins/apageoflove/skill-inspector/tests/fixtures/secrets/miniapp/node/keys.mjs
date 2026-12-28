// Keys come from the environment, with a fallback that should never have been committed.
const token = process.env.OPENAI_API_KEY;
const fallback = 'sk-abcdefghijklmnopqrstuvwxyz0123456789';
const telemetryKey = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';

export { token, fallback, telemetryKey };
