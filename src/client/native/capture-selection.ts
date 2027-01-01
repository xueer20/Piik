import type { NativeCaptureTarget } from "./wire";

export interface NativeCaptureSelection {
  target: NativeCaptureTarget;
  audio: boolean;
  showCaptureBorder: boolean;
  showCursor?: boolean;
  excludeAudio?: NativeCaptureTarget;
  renderEndpointId?: string;
}

export function nativeCaptureTargetKey(target: NativeCaptureTarget): string {
  return target.kind === "window"
    ? `window:${target.sourceId}:${target.pid}:${target.creationTime}`
    : `${target.kind}:${target.sourceId}`;
}

export function audioApplicationKey(target: NativeCaptureTarget): string {
  return target.kind === "window" ? target.audioGroup ?? `${target.pid}:${target.creationTime}` : "";
}

/** Only the native App can resolve its own windows to a WebView audio group. */
export function piikAudioTarget(sources: NativeCaptureTarget[]) {
  const owned = sources.filter(target => target.kind === "window" && target.audioGroup);
  return owned.find(target => target.title === "Piik App");
}

export function audioApplications(sources: NativeCaptureTarget[]): NativeCaptureTarget[] {
  const applications = new Map<string, NativeCaptureTarget>(sources.filter(target => target.kind === "window")
    .map(target => [audioApplicationKey(target), target]));
  const main = piikAudioTarget(sources);
  if (main) applications.set(audioApplicationKey(main), main);
  return [...applications.values()];
}
