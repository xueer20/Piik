import { mix, onMix } from "./studio";
import type { ChannelCommand, DomainReplyResult as ChannelReply, SoundboardSound } from "./protocol";

/** Mirrors the Core's SOUNDBOARD_AUDIO_BYTES: the largest clip a member may upload. */
export const SOUNDBOARD_AUDIO_BYTES = 1024 * 1024;
/** Mirrors the Core's SOUNDBOARD_MAX_DURATION_MS; the decoded audio may round by a frame or two. */
export const SOUNDBOARD_MAX_DURATION_MS = 10_000;
const SOUNDBOARD_DURATION_TOLERANCE_MS = 50;
// Load once off the channel startup path. Older deployments can still
// serve every clip through soundboard_get if this chunk is unavailable.
function loadPresets() {
  return import("./soundboard-presets").catch(() => null);
}

const VOLUME_KEY = "piik.soundboard.volume";

export interface SoundboardPlayEvent {
  roomId: string;
  id: string;
  name: string;
  userId: string;
  playId: string;
  time: number;
}

export type SoundboardLastPlay = SoundboardPlayEvent;

export interface SoundboardSnapshot {
  /** The room whose shared clips are loaded below. */
  roomId: string | null;
  /** Clips shared inside `roomId`; only the uploader may delete a clip. */
  sounds: readonly SoundboardSound[];
  loaded: boolean;
  loading: boolean;
  uploading: boolean;
  deleting: string | null;
  /** Localized copy key or server error code for the last failure. */
  error: string | null;
  /** Local playback volume for every soundboard clip, 0…1. */
  volume: number;
  lastPlay: SoundboardLastPlay | null;
  playing: boolean;
}

export interface SoundboardPort {
  request(command: ChannelCommand, result?: (event: ChannelReply, roomId?: string) => void): Promise<void>;
}

function loadVolume(): number {
  try {
    const stored = localStorage.getItem(VOLUME_KEY);
    if (stored !== null) {
      const value = Number(stored);
      if (Number.isFinite(value) && value >= 0 && value <= 1) return value;
    }
  } catch { /* storage unavailable */ }
  return 0.8;
}

function saveVolume(volume: number): void {
  try { localStorage.setItem(VOLUME_KEY, String(volume)); } catch { /* storage unavailable */ }
}

function errorCode(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "soundboard.failed";
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x4000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function decodeBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** MP3 files start with an ID3 tag or an MPEG audio frame sync. */
export function looksLikeMp3(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return true; // "ID3"
  return bytes[0] === 0xFF && (bytes[1] & 0xE0) === 0xE0;
}

async function decodedDuration(bytes: Uint8Array): Promise<number> {
  const Context = globalThis.AudioContext;
  if (!Context) return Number.NaN;
  const context = new Context();
  try {
    const buffer = await context.decodeAudioData(bytes.slice().buffer);
    return buffer.duration;
  } finally {
    void context.close().catch(() => {});
  }
}

/**
 * The current room's shared soundboard library and the local player every received clip uses.
 * Clips are stored and relayed by the server per room; each client plays them at its own volume.
 */
export class Soundboard {
  private listeners = new Set<() => void>();
  private state: SoundboardSnapshot;
  private readonly audio = new Map<string, Uint8Array>();
  private readonly fetching = new Map<string, Promise<Uint8Array | null>>();
  private readonly players = new Map<string, { element?: HTMLAudioElement; stop(): void }>();
  private audible = new Set<string>();
  private listVersion = 0;

  reconcile(rooms: Set<string>): void {
    if (rooms.size && !this.audible.size && this.state.volume) void loadPresets();
    this.audible = rooms;
    for (const [room, stop] of this.cues) if (!rooms.has(room)) stop();
    for (const [room, player] of this.players) if (!rooms.has(room)) player.stop();
  }

  private cache(key: string, bytes: Uint8Array): void {
    // Keep at most 16 MiB of encoded clips.
    if (this.audio.size >= 16) this.audio.delete(this.audio.keys().next().value!);
    this.audio.set(key, bytes);
  }

  constructor(private readonly port: SoundboardPort) {
    this.state = {
      roomId: null, sounds: [], loaded: false, loading: false, uploading: false, deleting: null,
      error: null, volume: loadVolume(), lastPlay: null, playing: false,
    };
  }

  getSnapshot = (): SoundboardSnapshot => this.state;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };

  private update(patch: Partial<SoundboardSnapshot>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  private applySounds(sounds: SoundboardSound[]): void {
    const sorted = [...sounds].sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id));
    this.update({ sounds: sorted, loaded: true });
  }

  library(roomId: string, sounds: SoundboardSound[]): void {
    if (this.state.roomId !== roomId) return;
    for (const old of this.state.sounds) {
      if (!sounds.some(sound => sound.id === old.id && sound.createdAt === old.createdAt))
        this.audio.delete(this.audioKey(roomId, old.id));
    }
    this.applySounds(sounds);
  }

  /** A mounted board follows one room. Retire the subscription with its panel. */
  follow(roomId: string): () => void {
    const version = ++this.listVersion;
    this.update({ roomId, sounds: [], loading: true, loaded: false, error: null });
    void this.port.request({ type: "soundboard_list", roomId, follow: true }, event => {
      if (version === this.listVersion && event.type === "soundboard") this.library(roomId, event.sounds);
    }).catch(error => {
      if (version === this.listVersion) this.update({ error: errorCode(error) });
    }).finally(() => {
      if (version === this.listVersion) this.update({ loading: false });
    });
    return () => {
      if (version !== this.listVersion) return;
      this.listVersion++;
      this.update({ roomId: null, sounds: [], loading: false, loaded: false });
      void this.port.request({ type: "soundboard_list", roomId, follow: false }).catch(() => {});
    };
  }

  /** Validate a chosen MP3 clip (10 seconds at most) and upload it to the room's shared library. */
  async upload(file: File, roomId: string, label: string): Promise<void> {
    this.update({ uploading: true, error: null });
    try {
      if (!/\.mp3$/i.test(file.name)) throw new Error("soundboard.notMp3");
      if (file.size <= 0 || file.size > SOUNDBOARD_AUDIO_BYTES) throw new Error("soundboard.tooLarge");
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!looksLikeMp3(bytes)) throw new Error("soundboard.notMp3");
      let duration: number;
      try {
        duration = await decodedDuration(bytes);
      } catch {
        throw new Error("soundboard.invalidAudio");
      }
      if (Number.isFinite(duration) && duration * 1000 > SOUNDBOARD_MAX_DURATION_MS + SOUNDBOARD_DURATION_TOLERANCE_MS) {
        throw new Error("soundboard.tooLong");
      }
      const name = label.trim();
      if (!name || name.length > 64) throw new Error("soundboard.invalidName");
      const id = crypto.randomUUID();
      await this.port.request({ type: "soundboard_upload", roomId, id, name, audio: encodeBase64(bytes) }, event => {
        if (event.type === "soundboard" && this.state.roomId === roomId) this.library(roomId, event.sounds);
      });
      this.cache(this.audioKey(roomId, id), bytes);
    } catch (error) {
      const code = errorCode(error);
      if (roomId === this.state.roomId) this.update({ error: code });
      throw error;
    } finally {
      this.update({ uploading: false });
    }
  }

  async remove(id: string, roomId: string): Promise<void> {
    this.update({ deleting: id, error: null });
    try {
      await this.port.request({ type: "soundboard_delete", roomId, id }, event => {
        if (event.type === "soundboard" && this.state.roomId === roomId) this.library(roomId, event.sounds);
      });
      this.audio.delete(this.audioKey(roomId, id));
    } catch (error) {
      if (roomId === this.state.roomId) this.update({ error: errorCode(error) });
      throw error;
    } finally {
      this.update({ deleting: null });
    }
  }

  /** Ask the server to play a clip to everyone in the room's voice session, including this member. */
  async play(roomId: string, id: string): Promise<void> {
    this.update({ error: null });
    try {
      await this.port.request({ type: "soundboard_play", roomId, id });
    } catch (error) {
      const code = errorCode(error);
      if (roomId === this.state.roomId) this.update({ error: code });
      throw error;
    }
  }

  /** The server announced a clip; fetch it if needed and play it at this member's volume. */
  handlePlay(event: SoundboardPlayEvent): void {
    const { roomId, id } = event;
    if (!this.audible.has(roomId) || this.state.lastPlay?.playId === event.playId) return;
    this.players.get(roomId)?.stop();
    this.update({ lastPlay: event });
    if (!this.state.volume) return;
    let unmix: (() => void) | undefined;
    const player: { element?: HTMLAudioElement; stop(): void } = {
      stop: () => {
        if (this.players.get(roomId) !== player) return;
        unmix?.();
        this.players.delete(roomId);
        if (player.element) {
          player.element.pause();
          URL.revokeObjectURL(player.element.src);
        }
        if (!this.players.size) this.update({ playing: false });
      },
    };
    this.players.set(roomId, player);
    void this.audioBytes(roomId, id).then(bytes => {
      if (this.players.get(roomId) !== player) return;
      const fail = (error: string) => {
        if (this.players.get(roomId) !== player) return;
        player.stop();
        this.update({ error });
      };
      if (!bytes) return fail("soundboard_unavailable");
      const element = player.element = new Audio(URL.createObjectURL(new Blob([bytes.slice()], { type: "audio/mpeg" })));
      const levels = () => { element.volume = this.state.volume * mix("effects"); };
      levels();
      unmix = onMix(levels);
      element.addEventListener("ended", player.stop, { once: true });
      element.addEventListener("error", () => fail("soundboard.invalidAudio"), { once: true });
      this.update({ playing: true });
      void element.play().catch(error => fail(error?.name === "NotAllowedError" ? "soundboard.autoplayBlocked" : "soundboard.invalidAudio"));
    });
  }

  setVolume(volume: number): void {
    const next = Math.min(1, Math.max(0, Number.isFinite(volume) ? volume : 0));
    saveVolume(next);
    for (const player of this.players.values()) {
      if (!next) player.stop();
      else if (player.element) player.element.volume = next * mix("effects");
    }
    this.update({ volume: next });
  }

  private readonly cues = new Map<string, () => void>();
  async cue(roomId: string, id: string, volume: number, local = false): Promise<void> {
    if (!volume || (!local && !this.audible.has(roomId))) return;
    const bytes = await this.audioBytes(roomId, id);
    if (!bytes || (!local && !this.audible.has(roomId))) return;
    this.cues.get(roomId)?.();
    const audio = new Audio(URL.createObjectURL(new Blob([bytes.slice()], { type: "audio/mpeg" })));
    const update = () => { audio.volume = volume * mix("cues"); };
    update();
    const release = onMix(update);
    const stop = () => {
      if (this.cues.get(roomId) !== stop) return;
      this.cues.delete(roomId);
      clearTimeout(timer);
      audio.pause();
      release();
      URL.revokeObjectURL(audio.src);
    };
    const timer = setTimeout(stop, 10500);
    this.cues.set(roomId, stop);
    audio.onended = audio.onerror = stop;
    await audio.play().catch(stop);
  }

  private audioKey(roomId: string, id: string): string {
    return `${roomId}:${id}`;
  }

  private async audioBytes(roomId: string, id: string): Promise<Uint8Array | null> {
    const key = this.audioKey(roomId, id);
    const cached = this.audio.get(key);
    if (cached) return cached;
    const pending = this.fetching.get(key);
    if (pending) return pending;
    if (id.startsWith("e3b4a60e-28d9-4430-a6cf-207f0605010")) {
      const data = (await loadPresets())?.presets.get(id);
      if (data?.startsWith("data:audio/") && data.includes(";base64,")) {
        const bytes = decodeBase64(data.slice(data.indexOf(",") + 1));
        this.cache(key, bytes);
        return bytes;
      }
    }
    let bytes: Uint8Array | null = null;
    const request = this.port.request({ type: "soundboard_get", roomId, id }, event => {
      if (event.type !== "soundboard_audio" || event.id !== id) return;
      bytes = decodeBase64(event.audio);
      this.cache(key, bytes);
    }).then(() => bytes).catch(() => null).finally(() => this.fetching.delete(key));
    this.fetching.set(key, request);
    return request;
  }
}
