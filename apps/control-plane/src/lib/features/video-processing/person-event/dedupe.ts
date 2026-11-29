export type DedupeEvent = {
  linkKey?: string | null;
  trackKey: string;
  eventType: string;
  sourceTimestamp: Date;
  confidence: number;
};

export function dedupeEvents<T extends DedupeEvent>(events: T[]): T[] {
  const best = new Map<string, T>();
  for (const event of events) {
    const second = Math.round(event.sourceTimestamp.getTime() / 1000);
    const key = `${event.linkKey || event.trackKey}|${event.eventType}|${second}`;
    const current = best.get(key);
    if (!current || event.confidence > current.confidence) best.set(key, event);
  }
  return [...best.values()];
}
