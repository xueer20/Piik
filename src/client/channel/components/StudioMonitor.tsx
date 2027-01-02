import { memberName } from "../member-name";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { isMusicSource } from "../protocol";
import type { ChannelController, ChannelMediaMetric } from "../types";
import { collectNativeConnectionMetrics, type NativeMetricSamples } from "../native-connection-metrics";
import { clearMix, degraded, listenStudio, mixLevels, repairVoice, studio } from "../studio";

type Row = { direction: string; id: string; name: string; kind: number; loss: number | null; delay: number | null; jitter: number | null; path: string };
const reports = new Map<string, Row[]>();
const watchers = new Set<() => void>();
function subscribe(fn: () => void) {
  watchers.add(fn);
  return () => { watchers.delete(fn); };
}
export function useReport(roomId: string) {
  return useSyncExternalStore(subscribe, () => reports.get(roomId), () => undefined);
}

export function poorLink(row: Pick<Row,"loss"|"delay"|"jitter">, latency = false) {
  return (row.loss ?? 0) >= (latency ? 18 : 8) || (row.jitter ?? 0) > 90 || (row.delay ?? 0) > (latency ? 280 : 450);
}

function Monitor({ channel, room }: { channel: ChannelController; room: string }) {
  const current = useRef(channel);
  current.current = channel;
  useEffect(() => {
    const abort = new AbortController();
    let service: string | null | undefined;
    let nextTopology = 0, previousPeers = "";
    const samples: NativeMetricSamples = new Map();
    const strikes = [0,0,0];
    const cold = new Map<string,number>();
    const lastRepair = new Map<string,number>();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const c = current.current;
      const signal = abort.signal;
      const [browser,native] = await Promise.all([
        c.connectionMetrics(room, undefined, signal).catch(() => null),
        c.appConnected ? c.appConnectionMetrics(room, undefined, signal).catch(() => null) : null,
      ]);
      if (signal.aborted) return;
      const rows: Row[] = [];
      const bad = new Set<number>();
      const measurements: ChannelMediaMetric[] = [...(browser?.samples ?? []),
        ...(native ? collectNativeConnectionMetrics(native, samples).filter(m => m.selected && (m.sampleAgeMs ?? 0) < 6000) : [])];
      // A service session may only appear once forwarding starts.
      const peers = [...new Set(measurements.map(m => m.peerId))].sort().join(",");
      if (peers && (previousPeers !== peers || Date.now() >= nextTopology)) {
        const topology = await c.roomTopology(room, undefined, signal).catch(() => null);
        if (signal.aborted) return;
        service = topology?.transitSession;
        nextTopology = Date.now() + (topology ? 30000 : 6000);
      }
      previousPeers = peers;
      const state = current.current.state;
      for (const m of measurements) {
        const p = state?.publications.find(value => value.id === m.publicationId && value.roomId === room);
        if (!p || p.paused) continue;
        const kind = isMusicSource(p.source) ? 1 : p.kind === "screen" ? 2 : 0;
        const s = m.metrics;
        const row = { id: m.flowId, direction:m.direction, kind, name: memberName(p.userId, state?.users.find(u => u.id === p.userId)?.name),
          loss: s.packetLossPercent ?? s.audioPacketLossPercent, delay: s.rttMs, jitter: s.jitterMs ?? s.audioJitterMs,
          path: s.relayed ? "TURN" : service === undefined ? "—" : service === m.peerId ? "SFU" : "P2P" };
        rows.push(row);
        if (m.direction === "send" && p.userId === c.self?.id && row.path === "P2P"
            && poorLink(row,studio().routes[kind] === "latency")) bad.add(kind);
        if (kind || m.direction !== "receive" || !studio().autoRepair) continue;
        const track = c.streams.get(p.id)?.getAudioTracks()[0];
        const speaker = state?.voice.find(v => v.sessionId === p.sessionId && v.roomId === room);
        // Silence alone is not proof of a dead receiver.
        const broken = speaker && !speaker.muted && !c.voicePlaybackByUser.get(p.userId)?.muted
          && !state?.voice.some(v => v.sessionId === c.sessionId && v.roomId === room && v.deafened)
          && (track?.readyState === "ended" || (track?.muted && (s.intervalPacketsLost ?? 0) > 0 && s.intervalPacketsReceived === 0));
        const count = broken ? (cold.get(p.id) ?? 0) + 1 : 0;
        cold.set(p.id,count);
        if (count >= 3 && Date.now() - (lastRepair.get(p.id) ?? 0) > 45000) {
          repairVoice(p.id);
          c.repairMember?.(p.id);
          lastRepair.set(p.id,Date.now());
        }
      }
      const held = degraded.get(room) ?? new Set<number>();
      for (let i=0; i<3; i++) {
        strikes[i] = bad.has(i) ? strikes[i]+1 : 0;
        if (strikes[i] >= 3 && !held.has(i) && ["auto","latency"].includes(studio().routes[i])) {
          held.add(i);
          degraded.set(room,held);
          c.syncStudio?.(room);
        }
      }
      reports.set(room,rows);
      watchers.forEach(fn => fn());
      timer = setTimeout(poll,3000);
    };
    void poll();
    return () => {
      abort.abort();
      clearTimeout(timer);
      degraded.delete(room);
      reports.delete(room);
      watchers.forEach(fn => fn());
    };
  }, [room, channel.sessionId]);
  return null;
}

export function StudioMonitor({ channel }: { channel: ChannelController }) {
  const current = useRef(channel);
  current.current = channel;
  const prefs = useSyncExternalStore(listenStudio,studio,studio);
  const [warning,setWarning] = useState(false);
  const rooms = channel.state?.voice.filter(v => v.sessionId === channel.sessionId).map(v => v.roomId) ?? [];
  const active = rooms.length > 0;
  useEffect(() => {
    if (!active || !channel.sessionId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      const c = current.current;
      const levels = new Map<string,number>();
      const users = new Map(c.state?.sessions.map(s => [s.id,s.userId]));
      if (studio().duckOthers || studio().balance || studio().duckSelf) {
        for (const v of c.state?.voice ?? []) if (v.sessionId === c.sessionId) {
          for (const [session,level] of await c.voiceActivity(v.roomId).catch(() => new Map<string,number>()))
            levels.set(session,Math.max(level,levels.get(session) ?? 0));
        }
      }
      if (stopped) return;
      mixLevels(levels,c.sessionId!,users,performance.now());
      timer = setTimeout(read,120);
    };
    void read();
    return () => { stopped = true; clearTimeout(timer); clearMix(); };
  }, [active,channel.sessionId]);

  useEffect(() => {
    const devices = navigator.mediaDevices;
    if (!active || !prefs.guard || !devices?.addEventListener) return;
    let prior: string[] = [], stopped = false;
    const check = async () => {
      const list = await devices.enumerateDevices().catch(() => null);
      if (stopped || !list) return;
      const ids = list.filter(d => d.kind === "audiooutput" && d.deviceId).map(d => d.deviceId);
      if (prior.some(id => !ids.includes(id))) {
        const c = current.current;
        for (const v of c.state?.voice ?? []) if (v.sessionId === c.sessionId) {
          if (!v.muted) void c.setMuted(v.roomId,true).catch(() => {});
          if (!v.deafened) void c.setDeafened(v.roomId,true).catch(() => {});
        }
        setWarning(true);
      }
      prior = ids;
    };
    void check();
    devices.addEventListener("devicechange",check);
    return () => { stopped = true; devices.removeEventListener("devicechange",check); };
  },[active,prefs.guard]);
  return <>{active && warning && <button className="studio-warning" onClick={() => setWarning(false)}>输出设备断开，请确认麦克风和收听状态 · 关闭</button>}
    {channel.connection === "connected" && typeof channel.connectionMetrics === "function" && typeof channel.roomTopology === "function" && rooms.map(id =>
      <Monitor key={id} channel={channel} room={id}/>)}</>;
}
