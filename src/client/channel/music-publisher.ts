import type { NativeCaptureTarget } from "../native/wire";
import type { ChannelApp } from "./app-link";

type App = Pick<ChannelApp, "connected" | "prepareMusic" | "ownsMusic" | "setCaptureTitle" | "commitCapture" | "cancelCapture" | "stopCapture" | "hasCapture">;
type Port = {
  app(): App | undefined;
  joined(roomId: string): boolean;
  lifetime(): AbortSignal;
  published(id: string): boolean;
  changed(): void;
};
type State = { phase: "idle" | "prepare" | "commit" | "stop"; failure?: string };
const idle: State = {phase:"idle"};

// The capture protocol is shared with older Apps. Audio never owns a picture stage, preview or viewer.
export class MusicPublisher {
  private state = idle;
  private listeners = new Set<() => void>();
  private pending?: { room: string; abort: AbortController };
  private current?: {room: string; id: string; app: App};
  constructor(private port: Port) {}
  snapshot = () => this.state;
  subscribe = (notify: () => void) => { this.listeners.add(notify); return () => { this.listeners.delete(notify); }; };
  private update(state: State) {
    this.state = state;
    this.listeners.forEach(notify => notify());
  }
  owns = (id: string) => this.port.app()?.ownsMusic?.(id) === true;
  async setTitle(id: string, title: string | null) {
    const app = this.port.app();
    if (app?.connected && app.ownsMusic(id)) await app.setCaptureTitle(id, title?.trim() || null);
  }
  captureState(id: string, failed: boolean) {
    if (this.current?.id === id && !this.owns(id)) this.current = undefined;
    if (failed && this.state.phase === "idle") this.update({phase:"idle", failure:"音乐音源已断开，请重新选择"});
    this.port.changed();
  }
  cancel = () => this.pending?.abort.abort();
  leave(room: string) {
    if (this.pending?.room === room) this.cancel();
    const item = this.current;
    if (item?.room === room) void this.stop(item.id);
  }
  async start(room: string, target: NativeCaptureTarget) {
    if (this.pending || this.state.phase !== "idle") return;
    const app = this.port.app();
    if (!app?.connected) return this.update({phase:"idle", failure:"桌面端未连接，请重新连接 App"});
    if (!this.port.joined(room)) return this.update({phase:"idle",failure:"请先加入语音房"});
    if (target.kind !== "application" && target.kind !== "device")
      return this.update({phase:"idle",failure:"请重新选择音乐应用或设备声音"});
    if (this.current && this.current.app === app && app.hasCapture(this.current.id)) return;
    const id = crypto.randomUUID();
    const abort = new AbortController();
    this.pending = {room,abort};
    const signal = AbortSignal.any([abort.signal, this.port.lifetime(), AbortSignal.timeout(15000)]);
    const check = () => {
      signal.throwIfAborted();
      if (!this.port.joined(room) || app !== this.port.app() || !app.connected) throw new Error("app_disconnected");
    };
    this.update({phase:"prepare"});
    let committing = false;
    let committed = false;
    let cleaned = false;
    const cleanup = () => {
      // A prepared lease cannot be cancelled while native commit is in flight.
      // A late acknowledgement still owns its matching stop, even after a retry.
      if (cleaned || committing) return;
      cleaned = true;
      void (committed ? app.stopCapture(id) : app.cancelCapture(id)).catch(() => {});
    };
    const operation = async () => {
      const prepared = await app.prepareMusic(id, room, target, signal);
      check();
      this.update({phase:"commit"});
      check();
      committing = true;
      try {
        await app.commitCapture(id, prepared.captureId);
        committed = true;
      } finally {
        committing = false;
        if (signal.aborted) cleanup();
      }
      check();
      this.port.changed();
      while (!this.port.published(id)) {
        check();
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      check();
      this.current = {room,id,app};
    };
    let rejectAbort: () => void = () => {};
    const cancelled = new Promise<never>((_,reject) => {
      rejectAbort = () => reject(signal.reason);
      signal.addEventListener("abort", rejectAbort, {once:true});
    });
    let failure: string | undefined;
    try { await Promise.race([operation(),cancelled]); }
    catch (err) {
      cleanup();
      if (!abort.signal.aborted) {
        const reason = err instanceof Error ? err.message : "";
        const step = this.snapshot().phase === "prepare" ? "音源采集" : "发布到房间";
        failure = signal.aborted ? step + "超时，请重试" :
          reason === "app_disconnected" ? "桌面端已断开，请重新连接" :
          step + "失败" + (/^[a-z_]{3,48}$/.test(reason) ? "（" + reason + "）" : "") +
          (step === "音源采集" ? "，请播放音源或改选整个电脑的声音" : "，请检查语音连接");
      }
    } finally {
      signal.removeEventListener("abort",rejectAbort);
      this.pending = undefined;
      this.update({phase:"idle",failure});
      this.port.changed();
    }
  }
  async stop(id: string) {
    if (this.pending || this.state.phase !== "idle") return;
    const app = this.port.app();
    if (!app?.connected || !app.hasCapture(id)) return this.update({phase:"idle",failure:"音源已断开，请检查桌面端"});
    this.update({phase:"stop"});
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([app.stopCapture(id), new Promise<never>((_,reject) => {
        timer=setTimeout(() => reject(new Error("timeout")),8000);
      })]);
      this.current = undefined;
      this.update(idle);
    } catch { this.update({phase:"idle",failure:"停止未确认，请检查桌面端后重试"}); }
    finally { clearTimeout(timer); this.port.changed(); }
  }
}
