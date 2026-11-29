export function logInfo(fields: Record<string, unknown>): void {
  console.log(JSON.stringify({ level: "info", time: new Date().toISOString(), ...fields }));
}

export function logError(fields: Record<string, unknown>): void {
  console.error(JSON.stringify({ level: "error", time: new Date().toISOString(), ...fields }));
}
