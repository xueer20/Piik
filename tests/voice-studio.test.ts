import { test, expect, afterEach } from "vitest";
import { defaults, change, clearMix, mix, mixLevels, profile, degraded, registerRepair, repairVoice } from "../src/client/channel/studio";
import { voiceKey } from "../src/client/channel/room-recovery";
import { poorLink } from "../src/client/channel/components/StudioMonitor";

afterEach(() => { clearMix(); change(defaults); });

test("local ducking respects separate buses, hold and smooth recovery", () => {
  change({duckOthers:true, depth:70, hold:800, master:80});
  const users = new Map([["speaker","user"]]);
  mixLevels(new Map([["self",.2]]),"self",users,10);
  expect(mix("music")).toBe(.8);
  mixLevels(new Map([["speaker",.2]]),"self",users,100);
  expect(mix("music")).toBeLessThan(.5);
  expect(mix("effects")).toBe(.8);
  expect(mix("voice")).toBe(.8);
  change({duckEffects:true});
  mixLevels(new Map(),"self",users,750);
  const quiet = mix("music");
  expect(mix("effects")).toBe(quiet);
  mixLevels(new Map(),"self",users,1200);
  expect(mix("music")).toBeGreaterThan(quiet);
  expect(mix("music")).toBeLessThan(.8);
  change({muted:["master"]});
  expect(mix("music")).toBe(0);
});
test("voice leveling follows user and can be opted out", () => {
  change({balance:true,excluded:["a"]});
  mixLevels(new Map([["1",.6],["2",.6],["3",.02]]),"self",new Map([["1","a"],["2","b"],["3","c"]]),100);
  expect(mix("voice","a")).toBe(1);
  expect(mix("voice","b")).toBeLessThan(1);
  expect(mix("voice","c")).toBeGreaterThan(1);
});
test("only the requested listener gets a recovery and retiring a stale track keeps the successor", () => {
  const calls:string[] = [];
  const old = registerRepair("a",()=>calls.push("old"));
  const active = registerRepair("a",()=>calls.push("new"));
  old(); repairVoice("b"); repairVoice("a"); active(); repairVoice("a");
  expect(calls).toEqual(["new"]);
  const src = {roomId:"r",sessionId:"s"};
  expect(voiceKey(src)).not.toEqual(voiceKey({...src,source:{kind:"music"}}));
});
test("fallback is scoped by room and kind, respects explicit routes", () => {
  expect(poorLink({loss:null,jitter:null,delay:null})).toBe(false);
  expect(poorLink({loss:10,jitter:20,delay:52})).toBe(true);
  expect(poorLink({loss:10,jitter:20,delay:52},true)).toBe(false);
  change({routes:["auto","auto","direct"],sounds:{r:{arrival:"clip"}}});
  degraded.set("r",new Set([1,2]));
  expect(profile("r","web").routes).toEqual(["auto","stable","direct"]);
  expect(profile("other","web").routes).toEqual(["auto","auto","direct"]);
  expect(profile("other","web").arrival).toBeNull();
});
