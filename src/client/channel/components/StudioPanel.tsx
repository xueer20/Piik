import { memberName } from "../member-name";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { change, degraded, listenStudio, repairVoice, studio, type Route } from "../studio";
import type { ChannelController } from "../types";
import { isMusicSource } from "../protocol";
import { Glyph } from "../../ui/icons";
import { captureVoiceMicrophone } from "../voice-participation";
import { createVoiceAudioContext, MicrophoneInput } from "../../media/microphone-input";
import { playbackOutput } from "../../media/playback-output";
import { poorLink, useReport } from "./StudioMonitor";
import "./studio-panel.css";

type Props = {channel: ChannelController; roomId: string};
const buses = { master:"主音量",voice:"语音",music:"一起听",effects:"音效",screen:"屏幕共享",cues:"提示音" };
const categories = ["语音","音乐","屏幕"];
const routes = { auto:"自动选择",latency:"低延迟优先",stable:"稳定优先",direct:"仅 P2P",relay:"仅中继" };
const presets = { 游戏:[100,100,30,35,55,30],聊天:[100,100,55,50,70,55],听歌:[100,75,100,25,40,25] };

function Devices({channel}: Pick<Props,"channel">) {
  const [status,statusText] = useState("");
  const [busy,setBusy] = useState(false);
  const [level,setLevel] = useState(0);
  const audio = useRef<HTMLAudioElement>(null);
  const cancel = useRef<() => void>(() => {});
  useEffect(() => {
    const release = playbackOutput.attach(audio.current!);
    return () => { cancel.current(); release(); };
  },[]);
  async function test(mic: boolean) {
    cancel.current();
    setBusy(true);
    const element = audio.current!;
    let url = "", disposed = false, stream: MediaStream | undefined, ctx: AudioContext | undefined;
    let timer = 0, frame = 0;
    let input: MicrophoneInput | undefined;
    const request = new AbortController();
    cancel.current = () => {
      disposed = true;
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      element.pause();
      element.removeAttribute("src");
      if (url) URL.revokeObjectURL(url);
      request.abort();
      input?.close();
      if (!input) {
        stream?.getTracks().forEach(t => t.stop());
        void ctx?.close();
      }
    };
    const done = (message:string) => {
      if (disposed) return;
      cancel.current();
      statusText(message);
      setBusy(false);
      setLevel(0);
    };
    const play = (source:string) => {
      element.src = source;
      element.onended = () => done("试听结束");
      element.onerror = () => done("播放失败，请检查输出设备");
      void element.play().catch(() => done("播放受阻，请检查输出设备"));
    };
    try {
      if (!mic) {
        const {presets} = await import("../soundboard-presets");
        if (!disposed) { statusText("正在播放测试铃声"); play(presets.get("e3b4a60e-28d9-4430-a6cf-207f06050104")!); }
        return;
      }
      statusText("等待麦克风权限…");
      const enhanced = channel.voiceInput.processing === "enhanced";
      ctx = createVoiceAudioContext(enhanced);
      await ctx.resume();
      stream = await captureVoiceMicrophone(channel.voiceInput, request.signal);
      if (disposed) { stream.getTracks().forEach(t => t.stop()); return; }
      input = new MicrophoneInput(stream, ctx, channel.voiceInput.volume, () => undefined, () => done("麦克风已断开"));
      await input.configure(stream, enhanced);
      if (disposed) return;
      statusText("本机录音 4 秒 · " + stream.getAudioTracks()[0].label);
      const tick = () => {
        setLevel(Math.min(1, (input?.level() ?? 0)*5));
        frame = requestAnimationFrame(tick);
      };
      tick();
      const chunks: Blob[] = [];
      const recorder = new MediaRecorder(input.stream);
      recorder.ondataavailable = e => chunks.push(e.data);
      recorder.onerror = () => done("录音失败");
      recorder.onstop = () => {
        if (disposed) return;
        input?.close();
        cancelAnimationFrame(frame);
        statusText("正在回放 · 建议使用耳机");
        url = URL.createObjectURL(new Blob(chunks,{type:recorder.mimeType}));
        play(url);
      };
      recorder.start();
      timer = window.setTimeout(() => { if (recorder.state === "recording") recorder.stop(); },4000);
    } catch { done("无法试听，请检查设备、浏览器权限和录音支持"); }
  }
  return <><audio ref={audio}/><div className="studio-presets">
    <button disabled={busy} onClick={() => void test(true)}>录音试听</button>
    <button disabled={busy} onClick={() => void test(false)}>测试耳机</button>
    {busy && <button onClick={() => { cancel.current(); setBusy(false); statusText(""); }}>停止</button>}</div>
    {busy && <meter min={0} max={1} value={level}/>}<small role="status">{status}</small></>;
}

export function Signal({roomId}:{roomId:string}) {
  const rows = useReport(roomId);
  const rtt = Math.max(-1,...(rows ?? []).map(r => r.delay ?? -1));
  const bad = rows?.some(r => poorLink(r));
  return <span className="studio-signal" data-bad={bad || undefined} title="媒体链路最高往返延迟">
    {rtt >= 0 ? Math.round(rtt)+" ms" : "—"}</span>;
}

export function StudioPanel({channel,roomId}:Props) {
  const s = useSyncExternalStore(listenStudio,studio,studio);
  const board = channel.soundboard;
  const clips = useSyncExternalStore(board.subscribe,board.getSnapshot);
  const rows = useReport(roomId);
  const [note,setNote] = useState("");
  const [probe,setProbe] = useState("");
  const measure = async () => {
    setProbe("检测中…");
    try {
      const start = performance.now();
      const response = await fetch("/healthz", { cache:"no-store", signal:AbortSignal.timeout(8000) });
      if (!response.ok || (await response.text()).trim() !== "piik-channel") throw Error();
      setProbe("频道 HTTP 往返 " + Math.round(performance.now()-start) + " ms");
    } catch { setProbe("频道检测超时或不可用"); }
  };
  useEffect(() => board.follow(roomId),[board,roomId]);
  const toggle = (key:keyof typeof s,label:string) => <label>{label}<input type="checkbox" checked={!!s[key]}
    onChange={e => change({[key]:e.target.checked})}/></label>;
  const range = (key:keyof typeof s,label:string,min=0,max=100,step=1,units="%") =>
    <label>{label}<input type="range" min={min} max={max} step={step} value={Number(s[key])}
      onChange={e => change({[key]:+e.target.value})}/><output>{String(s[key])}{units}</output></label>;
  const state = channel.state;
  const members = state?.voice.filter(v => v.roomId === roomId) ?? [];
  const self = members.find(v => v.sessionId === channel.sessionId);
  const sounds = s.sounds[roomId];
  return <div className="studio-panel">
    <div className="studio-presets">
      {Object.entries(presets).map(([name,levels]) => <button key={name} onClick={() =>
        change(Object.fromEntries(Object.keys(buses).map((bus,i) => [bus,levels[i]])))}>{name}</button>)}
      <button onClick={() => change({...Object.fromEntries(Object.keys(buses).map(k => [k,100])),muted:[]})}>重置音量</button>
    </div>
    {Object.entries(buses).map(([bus,name]) => <div className="studio-bus" key={bus}>
      <button aria-label={name+"静音"} aria-pressed={s.muted.includes(bus)}
        onClick={() => change({muted:s.muted.includes(bus) ? s.muted.filter(x => x!==bus) : [...s.muted,bus]})}>
        <Glyph name={s.muted.includes(bus) ? "speakerOff" : "speaker"} size={16}/></button>{range(bus as keyof typeof buses,name)}</div>)}
    <details><summary>语音避让与平衡</summary>
      {toggle("duckOthers","朋友说话时降低音乐")}{toggle("duckSelf","自己说话时降低音乐")}
      {toggle("duckEffects","同时降低音效")}{range("depth","降低幅度")}{range("hold","恢复等待",100,2500,100," ms")}
      {toggle("balance","自动平衡每个人的音量")}{s.balance && toggle("limit","限制自动增益后的最大音量")}
      {toggle("autoRepair","自动修复停播的语音")}
    </details>
    <details><summary>麦克风与耳机</summary><Devices channel={channel}/>{toggle("guard","输出设备断开时闭麦并暂停收听")}</details>
    <details><summary>我的进出房提示音</summary>
      <small>房间成员会听到选中的音效。可在音效页上传 MP3。</small>
      {(["arrival","departure"] as const).map(k => <label key={k}>{k==="arrival"?"加入语音":"退出语音"}
        <select value={sounds?.[k] || ""} onChange={e => {
          change({sounds:{...s.sounds,[roomId]:{...sounds,[k]:e.target.value}}});
          channel.syncStudio?.(roomId);
        }}><option value="">默认提示音</option>{clips.roomId===roomId && clips.sounds.map(clip =>
          <option key={clip.id} value={clip.id}>{clip.name}</option>)}</select>
        <button disabled={!sounds?.[k]} onClick={() => void board.cue(roomId,sounds![k]!,0.7,true)}>试听</button></label>)}
      {!self?.studio && <small>当前房间待确认共享提示音与线路支持</small>}
    </details>
    <details><summary>游戏语音小窗</summary><small>弹出房间小窗，切到语音，拖到目标位置后固定即可穿透鼠标。</small>
      {range("active","说话时不透明度",20)}{range("idle","安静时不透明度",0)}
      {range("avatar","头像大小",18,64,2," px")}{toggle("notices","显示谁加入或退出")}
    </details>
    <details><summary>媒体线路与质量</summary>
      <small>设置本机发送偏好。服务器策略优先，自动模式在连续高丢包时尝试中继。</small>
      {categories.map((name,i) => <label key={name}>{name}
        <select value={s.routes[i]} onChange={e => {
          const values = [...s.routes];
          values[i] = e.target.value as Route;
          degraded.get(roomId)?.delete(i);
          change({ routes: values });
          for (const v of state?.voice ?? []) if (v.sessionId === channel.sessionId) {
            degraded.get(v.roomId)?.delete(i);
            channel.syncStudio?.(v.roomId);
          }
        }}>{Object.entries(routes).map(([id,label]) => <option key={id} value={id}>{label}</option>)}</select>
        {degraded.get(roomId)?.has(i) && <small>请求中继</small>}</label>)}
      <label>音乐接收缓冲<select value={s.musicBuffer} onChange={e=>{
        change({musicBuffer:Number(e.target.value)});
        channel.refreshMusicBuffer();
      }}>
        <option value={0}>浏览器自动</option>
        <option value={100}>100 ms</option>
        <option value={180}>180 ms</option>
        <option value={300}>300 ms</option>
      </select></label>
      <small>仅对支持此设置的接收端生效。增大缓冲会增加音乐延迟。</small>
      <button disabled={probe==="检测中…"} onClick={() => void measure()}>检测频道连接</button>
      <small role="status">{probe}</small>
      {rows?.length ? rows.map((r,i) => <small key={r.id+i}>{r.name} · {categories[r.kind]}{r.direction==="send"?"发送":"接收"} · {r.path} · {r.delay?.toFixed(0)??"—"} ms · 丢包 {r.loss?.toFixed(1)??"—"}%</small>) : <small>等待媒体统计…</small>}
    </details>
    <details><summary>成员、版本与语音修复</summary>
      {members.map(v => {
        const member = state?.sessions.find(a => a.id === v.sessionId);
        if (!member) return null;
        const uid = member.userId;
        const voice = state?.publications.find(p => p.roomId===roomId && p.sessionId===v.sessionId && p.kind==="voice" && !isMusicSource(p.source));
        return <div className="studio-member" key={v.sessionId}>
          <strong>{memberName(uid, state?.users.find(u => u.id===uid)?.name)}</strong>
          <small>{v.studio?.build || "版本未知"} · 协议 {member.major}.{member.minor}</small>
          {v!==self && <>{s.balance && <label>自动平衡<input type="checkbox" checked={!s.excluded.includes(uid)}
            onChange={e => change({excluded:e.target.checked?s.excluded.filter(x=>x!==uid):[...s.excluded,uid]})}/></label>}
          <button disabled={!voice} onClick={() => {
            if (voice) { repairVoice(voice.id); channel.repairMember?.(voice.id); setNote("已请求重新接收此成员的语音"); }
          }}>重新连接此用户</button></>}
        </div>;
      })}<small role="status">{note}</small>
    </details>
  </div>;
}
