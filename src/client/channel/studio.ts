import type { VoiceStudio } from "./protocol";
import { SPEAKING_LEVEL } from "../media/voice-gate";

export type Route = VoiceStudio["routes"][number];
export const defaults = {
  master: 100, voice: 100, music: 100, screen: 100, effects: 100, cues: 100,
  duckOthers: false, duckSelf: false, duckEffects: false, depth: 65, hold: 800, musicBuffer: 180,
  balance: false, limit: true, guard: false, idle: 35, active: 100, avatar: 32,
  notices: true, autoRepair: true, excluded: [] as string[], muted: [] as string[],
  routes: ["auto","stable","auto"] as Route[],
  sounds: {} as Record<string, { arrival?: string; departure?: string }>,
};
type Settings = typeof defaults;
export type Bus = "voice" | "music" | "screen" | "effects" | "cues";
const key = "piik.voice.studio.v1";
let state = defaults;
try {
  const saved = JSON.parse(localStorage.getItem(key) || "{}");
  state = { ...defaults, ...saved };
} catch { /* Private storage may be disabled. */ }
const settings = new Set<() => void>();
const outputs = new Set<() => void>();
export const studio = () => state;
export function listenStudio(fn: () => void) {
  settings.add(fn);
  return () => { settings.delete(fn); };
}
export function onMix(fn: () => void) {
  outputs.add(fn);
  return () => { outputs.delete(fn); };
}
export function change(patch: Partial<Settings>) {
  state = { ...state, ...patch };
  try { localStorage.setItem(key, JSON.stringify(state)); } catch { /* session only */ }
  settings.forEach(fn => fn());
  outputs.forEach(fn => fn());
}
export const degraded = new Map<string, Set<number>>();
export function profile(room: string, build: string): VoiceStudio {
  const sounds = state.sounds[room];
  return { build, arrival: sounds?.arrival || null, departure: sounds?.departure || null,
    routes: state.routes.map((r,i) => degraded.get(room)?.has(i) && (r === "auto" || r === "latency") ? "stable" : r) };
}

let holdUntil = 0, duck = 1;
const leveling = new Map<string, number>();
export function mix(bus: Bus, user?: string) {
  if (state.muted.includes(bus) || state.muted.includes("master")) return 0;
  const base = state.master * state[bus] / 10000;
  if (bus === "voice" && user && state.balance && !state.excluded.includes(user)) return base * (leveling.get(user) ?? 1);
  return base * (bus === "music" || bus === "effects" && state.duckEffects ? duck : 1);
}
export function mixLevels(levels: ReadonlyMap<string,number>, self: string, users: Map<string,string>, now: number) {
  let changed = false;
  for (const [session, level] of levels) {
    if (!Number.isFinite(level) || level < SPEAKING_LEVEL) continue;
    if (session === self ? state.duckSelf : state.duckOthers) holdUntil = now + state.hold;
    const user = users.get(session);
    if (!user || session === self || !state.balance || state.excluded.includes(user)) continue;
    const prior = leveling.get(user) ?? 1;
    const target = Math.max(.35, Math.min(1.8, .09 / level));
    leveling.set(user, prior + (target - prior) * (target < prior ? .55 : .08));
    changed = true;
  }
  const target = now < holdUntil && (state.duckSelf || state.duckOthers) ? 1 - state.depth / 100 : 1;
  if (duck !== target) {
    duck = Math.abs(target - duck) < .01 ? target : duck + (target - duck) * (target < duck ? .85 : .32);
    changed = true;
  }
  if (changed) outputs.forEach(fn => fn());
}
export function clearMix() {
  leveling.clear();
  duck = 1;
  holdUntil = 0;
  degraded.clear();
  outputs.forEach(fn => fn());
}
const repairs = new Map<string, () => void>();
export function registerRepair(id: string, repair: () => void) {
  repairs.set(id, repair);
  return () => { if (repairs.get(id) === repair) repairs.delete(id); };
}
export function repairVoice(id: string) {
  repairs.get(id)?.();
}
