import type { Part } from "./plate";

/** The plate a person is working on, kept in this browser so a refresh or signing in again does not lose it. */
export type Draft = { parts: Part[]; filament: string; colour: string | null; preset: string; goal: string | null; settings: Record<string, number | string | boolean>; step: number };

const key = (userId: string) => `plate:${userId}`;
export const loadDraft = (userId: string): Draft | null => {
  try { const d = JSON.parse(localStorage.getItem(key(userId)) ?? "null"); return d?.parts?.length ? d : null; } catch { return null; }
};
export const saveDraft = (userId: string, d: Draft) => {
  try { if (d.parts.length) localStorage.setItem(key(userId), JSON.stringify(d)); else localStorage.removeItem(key(userId)); } catch { /* storage off: not kept */ }
};
