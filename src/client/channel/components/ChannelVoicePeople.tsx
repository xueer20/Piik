import { listenStudio, studio } from "../studio";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AudioVolumeMenu } from "../../components/living/AudioVolumeMenu";
import { PawnSvg } from "../../components/living/Pawn";
import { participantColor } from "../../components/living/participant-color";
import { SPEAKING_LEVEL } from "../../media/voice-gate";
import { PersonListeningButton } from "../../room-voice/VoiceAudioButtons";
import { useVoiceLevels } from "../../room-voice/use-voice-levels";
import { useCopy } from "../../ui/copy";
import { Glyph } from "../../ui/icons";
import { duplicateMemberNames, memberName } from "../member-name";
import { profileAvatar, roomName, roomVoicePeople } from "../presentation";
import type { ChannelController } from "../types";
import { resolveVoiceDockControls } from "../voice-dock-controls";

/** Everyone in the voice room this viewer talks in, for the room's own window: who speaks shows in place, and while
    the window takes presses each friend's volume can be set. */
export function ChannelVoicePeople({ channel, directRoomId, editing }: {
  channel: ChannelController; directRoomId: string; editing: boolean;
}) {
  const { t } = useCopy();
  const { state } = channel;
  const { activity } = resolveVoiceDockControls(channel, directRoomId);
  const roomId = activity?.roomId ?? "";
  const readRemote = !activity?.deafened;
  const readLevels = useCallback(() => channel.voiceActivity(roomId, !readRemote), [channel.voiceActivity, roomId, readRemote]);
  const levels = useVoiceLevels(readLevels, !!activity && (!activity.muted || readRemote));
  const prefs = useSyncExternalStore(listenStudio, studio, studio);
  const prior = useRef<{room:string; names:Map<string,string>} | null>(null);
  const [notice,setNotice] = useState("");
  useEffect(() => {
    if (!state || !activity) { prior.current = null; return; }
    const names = new Map<string,string>();
    for (const v of state.voice) if (v.roomId === roomId) {
      const id = state.sessions.find(s => s.id === v.sessionId)?.userId;
      if (id) names.set(v.sessionId, memberName(id, state.users.find(u => u.id === id)?.name));
    }
    const before = prior.current;
    prior.current = { room:roomId, names };
    if (!before || before.room !== roomId || !prefs.notices) return;
    const events: string[] = [];
    for (const [id,name] of names) if (!before.names.has(id)) events.push(name+" 加入了语音");
    for (const [id,name] of before.names) if (!names.has(id)) events.push(name+" 退出了语音");
    if (events.length) setNotice(events.join(" · "));
  },[state,activity,roomId,prefs.notices]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""),3500);
    return () => clearTimeout(timer);
  },[notice]);
  if (!state || !activity) return null;
  const appearances = roomVoicePeople(state, roomId, levels);
  const participants = state.users.filter(user => appearances.has(user.id));
  const duplicates = duplicateMemberNames(participants);
  return <div className="c3-speaking-people" aria-label={roomName(roomId, state)}>
    {notice && prefs.notices && <strong role="status" style={{gridColumn:"1/-1"}}>{notice}</strong>}
    {!participants.length && <p>{t("channel.roomTool.silent")}</p>}
    {participants.map(user => {
      const voice = appearances.get(user.id)!;
      const name = memberName(user.id, user.name, duplicates.has(user.name));
      const listen = editing && channel.self && user.id !== channel.self.id;
      const playback = listen ? channel.voicePlaybackByUser.get(user.id) : undefined;
      return <div key={user.id} style={{transition:"opacity 240ms ease", opacity: editing ? 1 :
        ((voice.level ?? 0) > SPEAKING_LEVEL ? prefs.active : prefs.idle)/100,
        ["--avatar" as string]:prefs.avatar+"px"}} data-speaking={(voice.level ?? 0) > SPEAKING_LEVEL || undefined}>
        <PawnSvg centered color={participantColor(user.id)} identity={user.id}
          avatar={profileAvatar(user, channel.profiles.get(user.id)) ?? undefined} voice={voice} />
        <span className="c3-speaking-name">{name}{channel.self?.id === user.id && activity.muted ? " · 已闭麦" : ""}</span>
        <span className="c3-speaking-mic" data-muted={!voice.microphone || undefined} role="img"
          aria-label={t(voice.microphone ? "voice.microphoneActive" : "voice.microphoneInactive")}>
          <Glyph name={voice.microphone ? "microphone" : "microphoneOff"} size={18} />
        </span>
        {listen && <AudioVolumeMenu volume={playback?.volume ?? 1} heading={name} label="voice.personVolume"
          onVolume={value => channel.setVoiceVolume(user.id, value)}>
          <PersonListeningButton muted={!!playback?.muted} size="compact" title={{ text: t("voice.listenTo", { name }) }}
            onClick={() => channel.setVoiceMuted(user.id, !playback?.muted)} />
        </AudioVolumeMenu>}
      </div>;
    })}
  </div>;
}
