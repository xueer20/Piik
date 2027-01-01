import type { NativeMusicApp } from "../native/wire";

export interface ListenTogetherOwnShare {
  id: string;
  app: string | null;
  name: string | null;
  title: string | null;
}

export interface ListenTogetherPort {
  /** This member's running music share, if any. */
  ownShare(): ListenTogetherOwnShare | undefined;
  /** Running music applications from the linked App. */
  musicApps(signal?: AbortSignal): Promise<NativeMusicApp[]>;
  setTitle(publicationId: string, title: string | null): Promise<void>;
}

/** The track line the music application's window names, with artist when the App reports one separately. */
export function musicNowPlaying(app: NativeMusicApp): string | null {
  const title = app.title?.trim();
  const artist = app.artist?.trim();
  const text = title && artist && !title.toLowerCase().includes(artist.toLowerCase())
    ? `${title} - ${artist}` : title || artist;
  return text?.slice(0, 60).replace(/[\uD800-\uDBFF]$/, "").trimEnd() || null;
}

/** Each publication owns one non-overlapping track reader. */
export class ListenTogether {
  private reader?: { id: string; controller: AbortController };

  constructor(private readonly port: ListenTogetherPort) {}

  reconcile(): void {
    const share = this.port.ownShare();
    if (share?.id === this.reader?.id) return;
    this.reader?.controller.abort();
    this.reader = undefined;
    if (!share) return;
    const controller = new AbortController();
    this.reader = { id: share.id, controller };
    const { signal } = controller;
    let last = share.title;
    let timer: ReturnType<typeof setTimeout>;
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    const read = async () => {
      try {
        const apps = await this.port.musicApps(signal);
        if (signal.aborted || this.port.ownShare()?.id !== share.id) return;
        const label = share.app || share.name;
        const app = apps.find(a => a.label === label || a.target.title === label || a.app === label);
        const title = app?.playing ? musicNowPlaying(app) : null;
        if (title !== last) {
          await this.port.setTitle(share.id, title);
          last = title;
        }
      } catch { /* Keep the current title until the App responds again. */ }
      finally {
        if (!signal.aborted) timer = setTimeout(read, 2000);
      }
    };
    void read();
  }
}
