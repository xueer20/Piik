import { change, defaults } from "../src/client/channel/studio";
import { act, createElement, type ComponentProps } from "react";
import { expect, it, vi } from "vitest";
import { ChannelVoicePeople } from "../src/client/channel/components/ChannelVoicePeople";
import { channelConnectionPreview } from "../src/client/pages/ChannelConnectionsPreview";
import { mountReactDOM } from "./fixtures/react-dom";

const levels = vi.hoisted(() => new Map<string, number>());
vi.mock("../src/client/room-voice/use-voice-levels", () => ({ useVoiceLevels: () => levels }));

it("keeps self and quiet participants in place while speaking changes within the focused voice room", async () => {
  const { state, sessionId, roomId } = channelConnectionPreview("voice");
  const { root, container: target, dispatch } = mountReactDOM();
  const setVoiceMuted = vi.fn();
  const props = { channel: { state, sessionId, self: state.users.find(user => user.id === "self-user"), setVoiceMuted,
    voicePlaybackByUser: new Map([["friend-user", { volume: 0.65, muted: true }]]), profiles: new Map() },
    directRoomId: roomId } as unknown as ComponentProps<typeof ChannelVoicePeople>;
  const render = (mode: "pinned" | "editing" = "pinned") => act(() => root.render(createElement(ChannelVoicePeople, { ...props, editing: mode === "editing" })));
  const rows = () => Array.from(target.getElementsByTagName("div")).filter(row => row.parentNode &&
    (row.parentNode as Element).getAttribute("class") === "c3-speaking-people");
  try {
    state.users.push({ ...state.users[0], id: "other", name: "Other" });
    state.sessions.push({ ...state.sessions[0], id: "other-session", userId: "other" });
    state.voice.push({ ...state.voice[0], roomId: "elsewhere", sessionId: "other-session" });
    state.voice.find(person => person.sessionId === "friend")!.muted = true;
    await render();
    const initial = rows();
    expect(initial.map(row => row.textContent)).toEqual(["Momo", "Nori", "Kiki"]);
    expect(initial.map(row => row.getElementsByTagName("span")[1].hasAttribute("data-muted"))).toEqual([false, false, true]);
    levels.set("self", 1);
    levels.set("friend", 1);
    await render();
    expect(rows().filter(row => row.hasAttribute("data-speaking"))).toEqual([initial[1]]);
    levels.clear();
    levels.set("host", 1);
    await render();
    expect(rows().filter(row => row.hasAttribute("data-speaking"))).toEqual([initial[0]]);
    rows().forEach((row, index) => expect(row).toBe(initial[index]));
    await render("editing");
    expect(rows().map(row => row.getElementsByTagName("button").length)).toEqual([1, 0, 1]);
    const friend = rows()[2];
    expect(friend.getElementsByTagName("input")[0].getAttribute("aria-valuetext")).toBe("65%");
    await act(() => dispatch("click", friend.getElementsByTagName("button")[0]));
    expect(setVoiceMuted).toHaveBeenCalledWith("friend-user", false);
    await render();
    expect(target.getElementsByTagName("button")).toHaveLength(0);
    expect(target.getElementsByTagName("input")).toHaveLength(0);
    await act(() => change({active:85, idle:25, avatar:42}));
    const active = (rows()[0] as HTMLElement).style;
    expect(active.getPropertyValue("--avatar")).toBe("42px");
    expect(String(active.opacity)).toBe("0.85");
    expect(String((rows()[1] as HTMLElement).style.opacity)).toBe("0.25");
    const update = (next: typeof state) => {
      props.channel = {...props.channel, state:next};
      return render();
    };
    const joined = {...state, voice:state.voice.map(v => v.sessionId==="other-session" ? {...v, roomId} :
      v.sessionId===sessionId ? {...v, muted:true} : v)};
    await update(joined);
    expect(target.textContent).toContain("Other 加入了语音");
    expect(target.textContent).toContain("已闭麦");
    await update(state);
    expect(target.textContent).toContain("Other 退出了语音");
  } finally {
    levels.clear();
    await act(() => root.unmount());
    change(defaults);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
