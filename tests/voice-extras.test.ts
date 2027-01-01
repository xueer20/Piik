import { afterEach, expect, test, vi } from "vitest";
import { ListenTogether } from "../src/client/channel/listen-together";
import { Soundboard, type SoundboardPlayEvent } from "../src/client/channel/soundboard";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

test("exact player, track change, pause and publication retirement", async () => {
  vi.useFakeTimers();
  const setTitle = vi.fn(async () => {});
  const app = { app: "x", label: "Player", playing: true, recognized: true,
    target: { kind: "application" as const, sourceId: "1", pid: 1, creationTime: "1", title: "Player" }, title: "A", artist: "B" };
  let active = true;
  const music = new ListenTogether({
    ownShare: () => active ? { id: "share", app: "Player", name: null, title: null } : undefined,
    musicApps: async () => [{ ...app, label: "Player Pro", target: { ...app.target, title: "Player Pro" }, title: "wrong" }, app],
    setTitle,
  });
  music.reconcile();
  await vi.advanceTimersByTimeAsync(0);
  app.title = "C";
  await vi.advanceTimersByTimeAsync(2000);
  app.playing = false;
  await vi.advanceTimersByTimeAsync(2000);
  active = false;
  music.reconcile();
  expect(vi.getTimerCount()).toBe(0);
  expect(setTitle.mock.calls).toEqual([["share", "A - B"], ["share", "C - B"], ["share", null]]);
});

test("only latest clip plays, duplicate events, silent rooms and stale fetches stay silent", async () => {
  const play = vi.fn(async () => {}), pause = vi.fn();
  vi.stubGlobal("Audio", class extends EventTarget {
    constructor(public src: string) { super(); }
    play = play;
    pause = pause;
  });
  const board = new Soundboard({ request: async (command, reply) => {
    if (command.type === "soundboard_get") reply?.({ type: "soundboard_audio", id: command.id, audio: "AAAA" });
  } });
  const event = (id: string): SoundboardPlayEvent => ({ id, roomId: "a", name: id, userId: "me", playId: id, time: 1 });
  board.handlePlay(event("silent"));
  expect(board.getSnapshot().lastPlay).toBeNull();
  board.reconcile(new Set(["a"]));
  board.handlePlay(event("first"));
  board.handlePlay(event("second"));
  board.handlePlay(event("second"));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(play).toHaveBeenCalledTimes(1);
  board.reconcile(new Set());
  expect(pause).toHaveBeenCalledOnce();
  expect(board.getSnapshot().playing).toBe(false);
  board.reconcile(new Set(["a"]));
  board.handlePlay(event("late"));
  board.reconcile(new Set());
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(play).toHaveBeenCalledTimes(1);
});

test("the board subscribes only while open and drops updates for other rooms", async () => {
  const actions: unknown[] = [];
  const board = new Soundboard({ request: async (command, reply) => {
    actions.push(command);
    reply?.({ type: "soundboard", sounds: [] });
  } });
  const close = board.follow("a");
  const clip = { id: "clip", name: "Chime", durationMs: 900, ownerId: "me", createdAt: 1 };
  board.library("b", [clip]);
  expect(board.getSnapshot().sounds).toEqual([]);
  board.library("a", [clip]);
  expect(board.getSnapshot().sounds).toEqual([clip]);
  close();
  board.library("a", [clip]);
  expect(board.getSnapshot().sounds).toEqual([]);
  expect(actions).toEqual([true, false].map(follow => ({ type: "soundboard_list", roomId: "a", follow })));
});
