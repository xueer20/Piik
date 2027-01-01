import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { Btn } from "../../components/living/primitives";
import { TitledCard } from "../../components/living/TitledCard";
import { AudioVolumeControl } from "../../components/living/AudioVolumeControl";
import { Glyph } from "../../ui/icons";
import { useCopy, type CopyKey } from "../../ui/copy";
import type { ChannelController } from "../types";
import type { ChannelPublication } from "../protocol";
import { isMusicSource } from "../protocol";
import type { NativeMusicApp, NativeCaptureTarget } from "../../native/wire";
import { musicNowPlaying } from "../listen-together";
import { MusicPlayer } from "./ChannelStage";
import "./voice-extras.css";
import { Signal, StudioPanel } from "./StudioPanel";

function errorCode(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "unknown";
}

type ScreenPublication = Extract<ChannelPublication, { kind: "screen" }>;
/** The room's music share: a music-native source, in the voice family or on a legacy screen. */
type MusicPublication = ScreenPublication | Extract<ChannelPublication, { kind: "voice" }>;
const isMusicShare = (value: ChannelPublication): value is MusicPublication => isMusicSource(value.source);

function userLabel(channel: ChannelController, userId: string, fallback: string): string {
  return channel.state?.users.find(user => user.id === userId)?.name ?? (channel.self?.id === userId ? channel.self.name : fallback);
}

const soundboardErrors: Record<string, CopyKey> = {
  "soundboard.notMp3": "soundboard.error.notMp3",
  "invalid_soundboard_audio": "soundboard.error.notMp3",
  "soundboard.tooLarge": "soundboard.error.tooLarge",
  "soundboard_too_large": "soundboard.error.tooLarge",
  "soundboard.tooLong": "soundboard.error.tooLong",
  "soundboard_too_long": "soundboard.error.tooLong",
  "soundboard.invalidAudio": "soundboard.error.invalidAudio",
  "soundboard.invalidName": "soundboard.error.invalidName",
  "soundboard_limit": "soundboard.error.limit",
  "soundboard_exists": "soundboard.error.exists",
  "soundboard_unavailable": "soundboard.error.missing",
  "room_unavailable": "soundboard.error.roomRequired",
  "voice_not_joined": "soundboard.error.voiceRequired",
  "soundboard.autoplayBlocked": "soundboard.error.autoplay",
  "invalid_request": "soundboard.error.unsupported",
  "unsupported": "soundboard.error.unsupported",
};

function soundboardErrorKey(code: string): CopyKey {
  return soundboardErrors[code] ?? "soundboard.error.failed";
}

type Panel = "music" | "soundboard" | "sliders";
type RoomProps = { channel: ChannelController; roomId: string };

export function VoiceExtras({ channel, roomId, compact = false }: RoomProps & { compact?: boolean }) {
  const { t } = useCopy();
  const id = useId();
  const anchor = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Panel>("music");
  const [chosen, setChosen] = useState("");
  const rooms = channel.state?.voice.filter(v => v.sessionId === channel.sessionId) ?? [];
  const current = rooms.find(v => v.roomId === chosen) ?? rooms.find(v => v.roomId === roomId);
  const target = current?.roomId ?? "";
  const name = (value: string) => channel.state?.channel.rooms.find(r => r.id === value)?.name ?? t("studio.room");
  const clips = useSyncExternalStore(channel.soundboard.subscribe, channel.soundboard.getSnapshot, channel.soundboard.getSnapshot);
  const own = channel.state?.publications.find((p): p is MusicPublication =>
    isMusicShare(p) && channel.ownedScreens.has(p.id));
  // The voice family's music share plays from here, and stays mounted while the
  // panel stands closed, so the room's music never stops with the popover.
  const heard = current?.deafened ? [] : (channel.state?.publications.filter((p): p is MusicPublication =>
    isMusicShare(p) && p.kind === "voice" && p.roomId === target && !channel.ownedScreens.has(p.id)
    && channel.streams.has(p.id)) ?? []);
  const modes: Panel[] = ["music", "soundboard", "sliders"];
  return <>
    <span className="studio-launch" data-compact={compact || undefined} ref={anchor}>
      {compact ? <Btn icon="soundboard" size="dense" className="is-tonal" textTooltip
        title={{ text: t("music.title") + " · " + t("soundboard.title") }} hasPopup="dialog"
        controls={id} popoverTarget={id} expanded={open} pressed={!!own || clips.playing} disabled={!roomId}
        onClick={() => setChosen(roomId)}/> : modes.map(mode => {
          if (mode === "sliders") return <button key={mode} className="studio-launch-mix" type="button"
            aria-label="混音与连接" aria-pressed={tab === mode && open} popoverTarget={id}
            onClick={e => {
              if (open && tab !== mode) e.preventDefault();
              setTab(mode);
              if (!open) setChosen(roomId);
            }}><Glyph name="sliders" size={16}/><Signal roomId={roomId}/></button>;
          const label = mode === "music" ? "music.title" : "soundboard.title";
          const active = mode === "music" ? !!own : clips.playing;
          return <Btn key={mode} icon={mode} size="dense" className="is-tonal" cap={label} title={label}
            hasPopup="dialog" controls={id} popoverTarget={id} expanded={open && tab === mode}
            disabled={!roomId} pressed={active}
            onClick={event => {
              if (open && tab !== mode) event?.preventDefault();
              setTab(mode);
              if (!open) setChosen(roomId);
            }}/>;
        })}
    </span>
    {heard.map(p => {
      const stream = channel.streams.get(p.id);
      return stream && <MusicPlayer key={p.id} stream={stream}
        label={p.title || p.source?.app || t("music.system")}/>;
    })}
    <TitledCard id={id} className="studio" anchor={anchor}
      placement={{ side: "above", align: "start", maxHeight: 610, minVisibleHeight: 208 }}
      onOpenChange={setOpen} label={name(target)}
      title={<span className="studio-room"><Glyph name="headphones" size={18}/>{rooms.length > 1 ?
        <select aria-label={t("studio.room")} value={target} onChange={e => setChosen(e.target.value)}>
          {rooms.map(r => <option key={r.roomId} value={r.roomId}>{name(r.roomId)}</option>)}
        </select> : <span>{name(target)}</span>}</span>}
      status={<div className="studio-tabs">{modes.map(mode =>
        <button type="button" key={mode} aria-pressed={tab === mode} onClick={() => setTab(mode)}>
          <Glyph name={mode} size={17}/>{mode === "sliders" ? <>混音 <Signal roomId={target}/></> : t(mode === "music" ? "music.title" : "soundboard.title")}
        </button>)}</div>}
      footer={open && tab === "soundboard" && <div className="studio-volume">
        <AudioVolumeControl label="soundboard.volume" max={1} volume={clips.volume} onVolume={v => channel.soundboard.setVolume(v)}/>
      </div>}>
      {open && target && <div key={target} className="studio-body">
        {current?.deafened && <small className="studio-warn">{t("studio.muted")}</small>}
        {tab === "sliders" ? <StudioPanel channel={channel} roomId={target}/> : tab === "music" ? <MusicRoom channel={channel} roomId={target} own={own} roomName={name}/>
          : <PadBank channel={channel} roomId={target}/>}
      </div>}
    </TitledCard>
  </>;
}

function MusicRoom({ channel, roomId, own, roomName }: RoomProps & {
  own?: MusicPublication; roomName: (room: string) => string;
}) {
  const { t } = useCopy();
  const [apps, setApps] = useState<NativeMusicApp[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "offline" | "failed">("loading");
  const [choice, choose] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const read = channel.musicApps;
  useEffect(() => {
    if (own) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    async function scan() {
      try {
        const list = await read(signal);
        if (!signal.aborted) { setApps(list); setStatus("ready"); }
      } catch (err) {
        if (!signal.aborted) {
          setApps([]);
          setStatus(["app_required", "app_disconnected"].includes(errorCode(err)) ? "offline" : "failed");
        }
      }
      if (!signal.aborted) timer = window.setTimeout(scan, 2400);
    }
    void scan();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [read, own?.id]);
  const key = (a: NativeMusicApp) => a.app + ":" + a.target.sourceId;
  const system = choice === "device";
  const main = apps.filter(a => a.recognized);
  const other = apps.filter(a => !a.recognized);
  const selected = choice ? apps.find(a => key(a) === choice) : main.find(a => a.playing) ?? main[0];
  const device: NativeCaptureTarget = { kind: "device", sourceId: "0", title: t("music.system") };
  const target = system ? device : selected?.target;
  const playing = !!own || !!selected?.playing;
  const source = own ? own.source?.app || t("music.system") : system ? device.title : selected?.label;
  const track = own ? own.title ?? null : selected?.playing ? musicNowPlaying(selected) : null;
  const remote = channel.state?.publications.filter((p): p is MusicPublication =>
    isMusicShare(p) && p.roomId === roomId && !channel.ownedScreens.has(p.id)) ?? [];
  const act = async () => {
    setBusy(true); setError(false);
    try {
      if (own) await channel.stopScreen(own.id);
      else if (target) await channel.startNativeScreen(roomId, { kind: "add", id: crypto.randomUUID() },
        { target, audio: true, showCaptureBorder: false });
      choose(undefined);
    } catch { setError(true); }
    finally { setBusy(false); }
  };
  const pick = (a: NativeMusicApp) => <button key={key(a)} type="button" aria-pressed={a === selected}
    disabled={busy} onClick={() => { choose(key(a)); setError(false); }}>
    <Glyph name={a === selected ? "check" : "music"} size={15}/><span>{a.label}</span>
    {a.playing && <i aria-label={t("music.playing")} role="img"/>}</button>;
  return <>
    {remote.map(p => {
      const subscribed = channel.state?.subscriptions.includes(p.id);
      // A voice-family music share subscribes on its own; a legacy screen share keeps its watch button.
      return <div key={p.id} className="studio-guest">
      <Glyph name="headphones" size={20}/><div><strong>{p.title || p.source?.app || t("music.system")}</strong>
        <small>{userLabel(channel, p.userId, t("music.someone"))} · {t("studio.live")}</small></div>
      {p.kind === "screen" && <Btn size="compact" icon={subscribed ? "headphonesOff" : "headphones"} title={subscribed ? "studio.leave" : "voice.listening.short"}
        disabled={!subscribed && channel.state?.voice.some(v => v.sessionId === channel.sessionId && v.roomId === roomId && v.deafened)}
        onClick={() => void (subscribed ? channel.unwatch(p.id) : channel.watch(p.id)).catch(() => setError(true))}/>}
    </div>})}
    {(own || status === "ready") ? <>
      <section className="studio-deck" data-live={!!own}>
        <div className="studio-record" aria-hidden="true"><i/></div>
        <div className="studio-track" role="status">
          <small>{own ? t("studio.live") + " · " + roomName(own.roomId) : source || t("studio.sources")}</small>
          <strong>{track || (own ? source : system ? t("studio.system") : selected ?
            t(playing ? "music.playing" : "music.paused") : t("studio.wait"))}</strong>
          {own && track && <small>{source}</small>}
        </div>
      </section>
      {!own && <>
        {main.length > 0 && <div className="studio-options" role="group" aria-label={t("studio.sources")}>{main.map(pick)}</div>}
        <details className="studio-more">
          <summary>{t("studio.others")}</summary>
          <div className="studio-options">{other.map(pick)}
            <button type="button" disabled={busy} aria-pressed={system} onClick={() => choose("device")}>
              <Glyph name="speaker" size={16}/>{device.title}</button>
          </div>
        </details>
      </>}
      {error && <small role="alert">{t("music.error.failed")}</small>}
      <Btn className="studio-action" icon={own ? "stop" : "headphones"} tone={own ? "danger" : "primary"}
        cap={own ? "studio.end" : "studio.start"} title={own ? "studio.end" : "studio.start"}
        disabled={!own && !target} busy={busy} onClick={() => void act()}/>
    </> : <div className="studio-note"><Glyph name="headphones" size={28}/>
      {t(status === "offline" ? "studio.offline" : status === "loading" ? "music.connecting" : "music.error.failed")}</div>}
  </>;
}

const presetLabels: Record<string, CopyKey> = {
  "e3b4a60e-28d9-4430-a6cf-207f06050100": "pad.clap",
  "e3b4a60e-28d9-4430-a6cf-207f06050101": "pad.duck",
  "e3b4a60e-28d9-4430-a6cf-207f06050102": "pad.pop",
  "e3b4a60e-28d9-4430-a6cf-207f06050103": "pad.cricket",
  "e3b4a60e-28d9-4430-a6cf-207f06050104": "pad.bell",
  "e3b4a60e-28d9-4430-a6cf-207f06050105": "pad.spring",
  "e3b4a60e-28d9-4430-a6cf-207f06050106": "pad.laser",
  "e3b4a60e-28d9-4430-a6cf-207f06050107": "pad.horn",
};

function PadBank({ channel, roomId }: RoomProps) {
  const { t } = useCopy();
  const bank = channel.soundboard;
  const snap = useSyncExternalStore(bank.subscribe, bank.getSnapshot);
  const picker = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [manage, setManage] = useState(false);
  const [remove, setRemove] = useState("");
  const [draft, setDraft] = useState<File>();
  const [label, setLabel] = useState("");
  const preview = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    if (channel.connection === "connected") return bank.follow(roomId);
  }, [bank, roomId, channel.connection]);
  useEffect(() => {
    const el = preview.current;
    if (!el || !draft) return;
    const url = URL.createObjectURL(draft);
    el.src = url;
    return () => { el.pause(); URL.revokeObjectURL(url); };
  }, [draft]);
  const ready = roomId === snap.roomId && snap.loaded;
  const clipName = (clip: { id: string; name: string }) => presetLabels[clip.id] ? t(presetLabels[clip.id]) : clip.name;
  const clips = ready ? snap.sounds : [];
  const mine = clips.filter(s => s.ownerId === channel.self?.id);
  const visible = manage ? mine : clips.filter(s => clipName(s).toLowerCase().includes(query.trim().toLowerCase()));
  const last = snap.lastPlay?.roomId === roomId ? snap.lastPlay : null;
  const message = snap.error && snap.roomId === roomId && <small role="alert">{t(soundboardErrorKey(snap.error))}</small>;
  const selectFile = () => picker.current?.click();
  const cancel = () => { setDraft(undefined); setLabel(""); };
  if (draft) return <form className="studio-draft" onSubmit={e => {
    e.preventDefault();
    if (snap.uploading) return;
    preview.current?.pause();
    void bank.upload(draft, roomId, label).then(() => { setQuery(""); cancel(); }).catch(() => {});
  }}>
    <label>{t("studio.name")}<input autoFocus required maxLength={64} value={label} onChange={e => setLabel(e.target.value)}/></label>
    <small>{t("studio.preview")}</small><audio ref={preview} controls preload="metadata"/>
    <small>{t("studio.limit")}</small>{message}
    <div className="studio-tools">
      <Btn quiet icon="x" size="compact" cap="common.cancel" title="common.cancel" disabled={snap.uploading} onClick={cancel}/>
      <button type="submit" disabled={!label.trim() || snap.uploading}>{t("soundboard.upload")}</button>
    </div>
  </form>;
  return <>
    <input ref={picker} type="file" hidden accept=".mp3,audio/mpeg" onChange={e => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      setDraft(file); setLabel(file.name.replace(/\.mp3$/i, "").slice(0, 64));
    }}/>
    {message}
    {!ready ? !message && <small role="status">{t("soundboard.loading")}</small> :
      clips.length === 0 ? <button type="button" className="studio-empty" onClick={selectFile}>
        <Glyph name="fileUp" size={32}/><strong>{t("studio.empty")}</strong><small>{t("studio.limit")}</small>
      </button> : <>
        <div className="studio-tools">
          {manage ? <strong>{t("studio.mine")}</strong> : <>
            <label className="studio-search"><Glyph name="search" size={16}/>
              <input type="search" placeholder={t("studio.search")} aria-label={t("studio.search")}
                value={query} onChange={e => setQuery(e.target.value)}/></label>
            <Btn icon="plus" size="compact" tone="primary" title="studio.add" textTooltip onClick={selectFile}/>
          </>}
          {(mine.length > 0 || manage) && <Btn icon={manage ? "check" : "pencil"} quiet size="compact" textTooltip
            cap={manage ? "studio.done" : undefined} title={manage ? "studio.done" : "studio.mine"}
            onClick={() => { setManage(!manage); setRemove(""); }}/>}
        </div>
        {!visible.length && <div className="studio-note">{t("studio.none")}</div>}
        {manage ? <div className="studio-manage">{visible.map(clip =>
          <div key={clip.id}><strong>{clip.name}</strong>
            {remove === clip.id && <Btn icon="x" quiet size="compact" title="common.cancel" onClick={() => setRemove("")}/>}
            <Btn icon="trash" tone="danger" quiet={remove !== clip.id} size="compact"
              title={{ text: t("soundboard.delete", { name: clip.name }) }} cap={remove === clip.id ? "studio.remove" : undefined}
              busy={snap.deleting === clip.id} onClick={() => {
                if (remove !== clip.id) { setRemove(clip.id); return; }
                void bank.remove(clip.id, roomId).then(() => { setRemove(""); if (mine.length === 1) setManage(false); }).catch(() => {});
              }}/>
          </div>)}</div> : <>
          <div className="studio-pads">{visible.map(clip => {
            const name = clipName(clip);
            const playing = snap.playing && last?.id === clip.id;
            return <button type="button" key={clip.id} data-playing={playing} data-color={clips.indexOf(clip) % 6}
              aria-label={t("soundboard.play", { name })} title={name + " · " + (presetLabels[clip.id] ? t("pad.preset") : userLabel(channel, clip.ownerId, t("music.someone")))}
              onClick={() => void bank.play(roomId, clip.id).catch(() => {})}>
              <span><Glyph name={playing ? "speaker" : "play"} size={14}/>
                <small>{t("soundboard.duration", { seconds: (clip.durationMs / 1000).toFixed(1) })}</small>
              </span><strong>{name}</strong>
            </button>;
          })}</div>
          <small role="status">{last ? t("soundboard.lastPlay", { name: userLabel(channel, last.userId, t("music.someone")), sound: clipName(last) }) : t("studio.tap")}</small>
        </>}
      </>}
  </>;
}
