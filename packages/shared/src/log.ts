export function log(level: string, message: string, fields: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ ts: new Date().toISOString(), level, message, service: process.env.SERVICE_NAME ?? 'pariksha', ...fields }));
}
