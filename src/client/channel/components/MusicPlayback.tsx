import { useEffect, useRef, useState } from "react";
import { playbackOutput } from "../../media/playback-output";
import { isMusicSource } from "../protocol";
import { mix, onMix } from "../studio";
import type { ChannelController } from "../types";

// One audio element per remote publication. The dock, the floating window and the
// track title may all change without taking ownership of the receiver.
export function MusicPlayback({channel}: {channel:ChannelController}) {
  const state = channel.state;
  if (!state) return null;
  const rooms = new Set(state.voice.filter(v=>v.sessionId===channel.sessionId && !v.deafened).map(v=>v.roomId));
  return <>{state.publications.map(p=>{
    if (p.kind!=="voice" || !isMusicSource(p.source) || !rooms.has(p.roomId) || channel.musicPublisher.owns(p.id)) return null;
    const stream = channel.streams.get(p.id);
    return stream && <MusicPlayer key={p.id} stream={stream} label={p.title || p.source?.app || "一起听"} compact/>;
  })}</>;
}

export function MusicPlayer({stream,label,compact=false}:{stream:MediaStream;label:string;compact?:boolean}) {
  const ref = useRef<HTMLAudioElement>(null);
  const [blocked,setBlocked] = useState(false);
  useEffect(()=>{
    const element = ref.current;
    if (!element) return;
    let active = true;
    let level = 1, applied = -1;
    const update = () => {
      applied = Math.min(1,level * mix("music"));
      element.volume = applied;
    };
    const volume = () => {
      if (Math.abs(element.volume-applied)>0.001) { level=element.volume; update(); }
    };
    const play = () => {
      if (!active || !element.paused) return;
      void element.play().catch(e=>{ if (active && e?.name!=="AbortError") setBlocked(true); });
    };
    const visible = () => { if (document.visibilityState==="visible") play(); };
    const release = playbackOutput.attach(element);
    const unsubscribe = onMix(update);
    element.srcObject = stream;
    update();
    element.addEventListener("volumechange",volume);
    const track = stream.getAudioTracks()[0];
    if (compact) {
      track?.addEventListener("unmute",play);
      document.addEventListener("visibilitychange",visible);
    }
    play();
    return ()=>{
      active = false;
      release();
      unsubscribe();
      element.removeEventListener("volumechange",volume);
      track?.removeEventListener("unmute",play);
      document.removeEventListener("visibilitychange",visible);
      element.srcObject=null;
    };
  },[stream,compact]);
  return <><audio ref={ref} autoPlay controls={!compact} hidden={compact} aria-label={label} onPlaying={()=>setBlocked(false)}/>
    {blocked && compact && <button className="studio-warning" onClick={()=>void ref.current?.play().catch(()=>{})}>点击恢复音乐播放</button>}</>;
}
