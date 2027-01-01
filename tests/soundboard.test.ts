import { expect, test, vi } from "vitest";
import { Soundboard } from "../src/client/channel/soundboard";
import { presets } from "../src/client/channel/soundboard-presets";

test("built-in clips play after the broadcast without fetching room audio", async () => {
  const play = vi.fn(async () => {});
  vi.stubGlobal("Audio", class {
    constructor(public src: string) {}
    play = play;
    pause() {}
    addEventListener() {}
  });
  const request = vi.fn(async () => {});
  const board = new Soundboard({ request });
  try {
    board.reconcile(new Set(["room"]));
    expect(presets.size).toBe(8);
    const id = "e3b4a60e-28d9-4430-a6cf-207f06050100";
    await board.play("room", id);
    expect(play).not.toHaveBeenCalled();
    const event = { roomId: "room", id, name: "clip", userId: "me", playId: "1", time: 1 };
    board.handlePlay(event);
    await vi.waitFor(() => expect(play).toHaveBeenCalledOnce());
    board.handlePlay({ ...event, playId: "2" });
    await vi.waitFor(() => expect(play).toHaveBeenCalledTimes(2));
    expect(request.mock.calls).toEqual([[{ type: "soundboard_play", roomId: "room", id }]]);
    board.handlePlay({ ...event, id: "custom", playId: "3" });
    expect(request).toHaveBeenLastCalledWith({ type: "soundboard_get", roomId: "room", id: "custom" }, expect.any(Function));
  } finally {
    board.reconcile(new Set());
    vi.unstubAllGlobals();
  }
});
