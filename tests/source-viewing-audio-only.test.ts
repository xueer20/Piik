import { expect, test } from "vitest";
import { SourceViewing, type SourceViewingPort } from "../src/client/channel/source-viewing";
import { receivedVoicePublications } from "../src/client/channel/presentation";
import { roomVoiceCandidates } from "../src/client/channel/use-voice-playback";
import type { ChannelSnapshot } from "../src/client/channel/protocol";

interface Recorded { type: string; publicationId: string; enabled: boolean }

function voicePublication(id: string, userId: string) {
  return { id, kind: "voice", roomId: "room", userId, source: { kind: "voice" } } as unknown as ChannelSnapshot["publications"][number];
}

function screenPublication(id: string, userId: string, audioOnly: boolean | undefined) {
  return {
    id, kind: "screen", roomId: "room", userId,
    source: { kind: "screen", title: "sound", ...(audioOnly === undefined ? {} : { audioOnly }) },
  } as unknown as ChannelSnapshot["publications"][number];
}

/** The room's music share in the voice family: a music-native source, no microphone. */
function musicPublication(id: string, userId: string, sessionId: string) {
  return { id, kind: "voice", roomId: "room", userId, sessionId, paused: false, audience: [],
    source: { kind: "music", name: null, audioOnly: true, app: "music" },
  } as unknown as ChannelSnapshot["publications"][number];
}

/** A legacy publisher's music share: an audio-only source of the screen kind. */
function legacyMusicPublication(id: string, userId: string, sessionId: string) {
  return { id, kind: "voice", roomId: "room", userId, sessionId, paused: false, audience: [],
    source: { kind: "screen", name: null, audioOnly: true, app: "music" },
  } as unknown as ChannelSnapshot["publications"][number];
}

function micPublication(id: string, userId: string, sessionId: string) {
  return { id, kind: "voice", roomId: "room", userId, sessionId, paused: false, audience: [],
    source: { kind: "voice" },
  } as unknown as ChannelSnapshot["publications"][number];
}

function state(publications: ChannelSnapshot["publications"]): ChannelSnapshot {
  return { channel: { id: "site", rooms: [] },
    voice: publications.some(p => p.kind === "voice" && p.userId === "me")
      ? [{ roomId: "room", sessionId: "session", muted: false, deafened: false }] : [], publications, subscriptions: [], watchActivities: [], watchSubscriptions: [] } as unknown as ChannelSnapshot;
}

function harness(selfId: string | undefined) {
  const requests: Recorded[] = [];
  const session = {
    view: () => ({
      self: selfId === undefined ? undefined : { id: selfId },
      sessionId: "session",
      connection: "connected",
      localScreens: new Set<string>(),
      pending: new Set<string>(),
      state: undefined,
    }),
    snapshot: () => undefined,
    socket: () => null,
    app: () => undefined,
    connectApp: async () => undefined as never,
    stages: () => ({
      stage: () => undefined, get: () => undefined, watchStage: () => undefined,
      player: () => undefined, pendingPlayer: () => undefined, players: () => [],
    }),
    action: (_key: string, work: () => Promise<unknown>) => work(),
    pending: () => false,
    request: async (command: Recorded) => { requests.push(command); },
    write: () => {},
    input: () => ({ close: () => {} }),
    media: () => ({ screenPresentation: () => {}, receiveStage: () => {} }),
    delivery: () => ({ read: async () => undefined, cancel: () => {} }),
    lifetime: () => new AbortController().signal,
    localEndpoint: () => {},
    context: () => () => {},
    connectionContext: () => ({ available: () => true, current: () => {} }),
    retirePlayer: () => {},
    stopOwned: async () => {},
    activateOwner: () => {},
    reconcileBytes: async () => {},
    refreshActivity: () => {},
    browseRooms: () => {},
    patch: () => {},
    changed: () => {},
  } as unknown as SourceViewingPort;
  return { viewing: new SourceViewing(session), requests, session };
}

test("a voice member hears an audio-only share without picking Watch", async () => {
  const { viewing, requests } = harness("me");
  const snapshot = state([voicePublication("voice-1", "me"), screenPublication("screen-1", "other", true)]);
  (viewing as unknown as { reconcileAutoWatch(s: ChannelSnapshot): void }).reconcileAutoWatch(snapshot);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(requests).toEqual([{ type: "subscribe", publicationId: "screen-1", enabled: true }]);
});

test("leaving voice drops the auto-watch of an audio-only share", async () => {
  const { viewing, requests } = harness("me");
  const reconcile = (viewing as unknown as { reconcileAutoWatch(s: ChannelSnapshot): void }).reconcileAutoWatch.bind(viewing);
  reconcile(state([voicePublication("voice-1", "me"), screenPublication("screen-1", "other", true)]));
  await new Promise(resolve => setTimeout(resolve, 0));
  requests.length = 0;
  reconcile(state([voicePublication("voice-2", "someone-else"), screenPublication("screen-1", "other", true)]));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(requests).toEqual([{ type: "subscribe", publicationId: "screen-1", enabled: false }]);
});

test("a picture share in voice stays manual and an audio-only share outside voice stays silent", async () => {
  const { viewing, requests } = harness("me");
  const reconcile = (viewing as unknown as { reconcileAutoWatch(s: ChannelSnapshot): void }).reconcileAutoWatch.bind(viewing);
  reconcile(state([voicePublication("voice-1", "me"), screenPublication("screen-1", "other", undefined), screenPublication("screen-2", "other", true)]));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(requests).toEqual([{ type: "subscribe", publicationId: "screen-2", enabled: true }]);
  requests.length = 0;
  const away = harness("me");
  const awayReconcile = (away.viewing as unknown as { reconcileAutoWatch(s: ChannelSnapshot): void }).reconcileAutoWatch.bind(away.viewing);
  awayReconcile(state([screenPublication("screen-3", "other", true)]));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(away.requests).toEqual([]);
});
test("auto-listening follows the exact room and session even without a published microphone", async () => {
  const { viewing, requests } = harness("me");
  const snapshot = state([screenPublication("music", "other", true)]);
  const reconcile = () => (viewing as unknown as { reconcileAutoWatch(s: ChannelSnapshot): void }).reconcileAutoWatch(snapshot);
  snapshot.voice = [
    { sessionId: "session", roomId: "other", muted: true, deafened: false },
    { sessionId: "second", roomId: "room", muted: false, deafened: false },
  ];
  reconcile();
  expect(requests).toHaveLength(0);
  snapshot.voice[0].roomId = "room";
  reconcile();
  await new Promise(resolve => setTimeout(resolve, 0));
  snapshot.voice[0].deafened = true;
  reconcile();
  expect(requests.map(r => r.enabled)).toEqual([true, false]);
});
test("auto-listening skips the publishing session and retries a rejected opening on a later snapshot", async () => {
  const { viewing, requests, session } = harness("me");
  const own = { ...screenPublication("own", "me", true), sessionId: "session" };
  const snapshot = state([voicePublication("mic", "me"), own, screenPublication("other", "other", true)]);
  const reconcile = () => (viewing as unknown as { reconcileAutoWatch(s: ChannelSnapshot): void }).reconcileAutoWatch(snapshot);
  const request = session.request;
  session.request = async () => { throw new Error("room_busy"); };
  reconcile();
  await new Promise(resolve => setTimeout(resolve, 0));
  session.request = request;
  reconcile();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(requests).toEqual([{ type: "subscribe", publicationId: "other", enabled: true }]);
});

test("a voice-family music share never enters the screen viewer path", async () => {
  const { viewing, requests } = harness("me");
  const snapshot = state([voicePublication("voice-1", "me"), musicPublication("music-1", "other", "z")]);
  (viewing as unknown as { reconcileAutoWatch(s: ChannelSnapshot): void }).reconcileAutoWatch(snapshot);
  await new Promise(resolve => setTimeout(resolve, 0));
  // The room subscribes voice-family shares by itself; the screen viewer never opens one.
  expect(requests).toEqual([]);
});

test("a legacy screen-kind music share still rides the screen viewer path while versions mix", async () => {
  const { viewing, requests } = harness("me");
  const snapshot = state([voicePublication("voice-1", "me"), legacyMusicPublication("music-1", "other", "z")]);
  // A legacy publisher keeps its music share in the screen family; the voice member
  // still hears it through the screen viewer until the publisher moves to the voice family.
  (viewing as unknown as { reconcileAutoWatch(s: ChannelSnapshot): void }).reconcileAutoWatch(snapshot);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(requests).toEqual([]);
  const screen = { ...legacyMusicPublication("music-2", "other", "z"), kind: "screen" } as ChannelSnapshot["publications"][number];
  const legacy = harness("me");
  const legacySnapshot = state([voicePublication("voice-1", "me"), screen]);
  (legacy.viewing as unknown as { reconcileAutoWatch(s: ChannelSnapshot): void }).reconcileAutoWatch(legacySnapshot);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(legacy.requests).toEqual([{ type: "subscribe", publicationId: "music-2", enabled: true }]);
});

test("the room's music share keeps the voice player for microphones", () => {
  const snapshot = state([voicePublication("voice-1", "me"),
    musicPublication("music-1", "other", "z"), micPublication("mic-1", "other", "z")]) as ChannelSnapshot;
  snapshot.voice = [
    { roomId: "room", sessionId: "session", muted: false, deafened: false },
    { roomId: "room", sessionId: "z", muted: false, deafened: false },
  ];
  snapshot.subscriptions = ["music-1", "mic-1"];
  const streams = new Map([["music-1", {} as MediaStream], ["mic-1", {} as MediaStream]]);
  expect(receivedVoicePublications(snapshot, "session", streams).map(p => p.id)).toEqual(["mic-1"]);
  expect(roomVoiceCandidates(snapshot, "session", "room").map(p => p.id)).toEqual(["mic-1"]);
});

test("a legacy music source still reads as music for the voice player", () => {
  const snapshot = state([voicePublication("voice-1", "me"),
    legacyMusicPublication("music-1", "other", "z"), micPublication("mic-1", "other", "z")]) as ChannelSnapshot;
  snapshot.voice = [
    { roomId: "room", sessionId: "session", muted: false, deafened: false },
    { roomId: "room", sessionId: "z", muted: false, deafened: false },
  ];
  snapshot.subscriptions = ["music-1", "mic-1"];
  const streams = new Map([["music-1", {} as MediaStream], ["mic-1", {} as MediaStream]]);
  expect(receivedVoicePublications(snapshot, "session", streams).map(p => p.id)).toEqual(["mic-1"]);
  expect(roomVoiceCandidates(snapshot, "session", "room").map(p => p.id)).toEqual(["mic-1"]);
});
