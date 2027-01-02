import { expect, it, vi } from "vitest";
import { MusicPublisher } from "../src/client/channel/music-publisher";

const target = { kind:"device",sourceId:"0",title:"Device" } as const;
function scenario() {
  let active = false;
  const app = {
    connected:true, ownsMusic:()=>active, setCaptureTitle:vi.fn(async()=>{}), hasCapture:()=>active,
    prepareMusic:vi.fn(async()=>({captureId:"A"})),
    commitCapture:vi.fn(async()=>{active=true;return {id:"A",kind:"capture"};}),
    cancelCapture:vi.fn(async()=>{}),
    stopCapture:vi.fn(async()=>{active=false;}),
  };
  const lifetime = new AbortController();
  const music = new MusicPublisher({
    app:()=>app as unknown as ReturnType<ConstructorParameters<typeof MusicPublisher>[0]["app"]>,
    lifetime:()=>lifetime.signal,joined:()=>true,changed:()=>{},published:()=>active,
  });
  return {music,app,lifetime};
}

it("publishes only one audio lease without a stage and stops it on room exit",async()=>{
  const {music,app}=scenario();
  await Promise.all([music.start("living",target),music.start("living",target)]);
  expect(music.snapshot().failure).toBeUndefined();
  expect(app.prepareMusic).toHaveBeenCalledOnce();
  expect(app.commitCapture).toHaveBeenCalledOnce();
  music.leave("other");
  expect(app.stopCapture).not.toHaveBeenCalled();
  music.leave("living");
  expect(app.stopCapture).toHaveBeenCalledOnce();
});

it("cancels a pending audio selection without committing a late result",async()=>{
  const {music,app}=scenario();
  let finish!:()=>void;
  app.prepareMusic.mockImplementationOnce(()=>new Promise(resolve=>{finish=()=>resolve({captureId:"A"});}));
  const start=music.start("living",target);
  music.cancel();
  await start;
  finish();
  await Promise.resolve();
  expect(app.cancelCapture).toHaveBeenCalledOnce();
  expect(app.commitCapture).not.toHaveBeenCalled();
  expect(music.snapshot().phase).toBe("idle");
});

it("distinguishes source errors from channel publication errors and allows a retry",async()=>{
  const {music,app}=scenario();
  app.prepareMusic.mockRejectedValueOnce(new Error("capture_unavailable"));
  await music.start("living",target);
  expect(music.snapshot().failure).toContain("音源采集");
  app.commitCapture.mockRejectedValueOnce(new Error("room_unavailable"));
  await music.start("living",target);
  expect(music.snapshot().failure).toContain("发布到房间");
  await music.start("living",target);
  expect(music.snapshot().failure).toBeUndefined();
});

it("stops a late successful commit exactly once without cancelling the busy lease", async () => {
  const { music, app } = scenario();
  let finish!: () => void;
  app.commitCapture.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ id: "A", kind: "capture" });
  }));
  const started = music.start("living", target);
  await vi.waitFor(() => expect(music.snapshot().phase).toBe("commit"));
  music.cancel();
  await started;
  expect(app.cancelCapture).not.toHaveBeenCalled();
  finish();
  await vi.waitFor(() => expect(app.stopCapture).toHaveBeenCalledOnce());
  expect(music.snapshot().phase).toBe("idle");
});

it("keeps the same audio lease when the current track title changes", async () => {
  const { music, app } = scenario();
  await music.start("living", target);
  const [id, room, selected] = app.prepareMusic.mock.calls[0] as unknown as [string, string, typeof target];
  expect(room).toBe("living");
  expect(selected).toEqual(target);
  await music.setTitle(id, "One");
  await music.setTitle(id, "Two");
  expect(app.setCaptureTitle).toHaveBeenLastCalledWith(id, "Two");
  expect(app.commitCapture).toHaveBeenCalledOnce();
  expect(app.stopCapture).not.toHaveBeenCalled();
});
