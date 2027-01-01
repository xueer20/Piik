//! Room-shared soundboard clips: validated 10-second MP3 files stored per room beside channel data.
//! Every member inside a room shares that room's library; clips never cross into another room.
use base64ct::{Base64, Encoding};
use piik_core::wire::{SoundboardSound, SOUNDBOARD_AUDIO_BYTES, SOUNDBOARD_MAX_DURATION_MS};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use uuid::Uuid;

/// Clients may encode a whole second plus frame rounding; the UI enforces the exact ten seconds.
const DURATION_TOLERANCE_MS: u32 = 150;
const MAX_SOUNDS_PER_OWNER: usize = 30;
const MAX_NAME_CHARS: usize = 64;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct StoredSound {
    id: Uuid,
    room_id: String,
    owner_id: Uuid,
    name: String,
    duration_ms: u32,
    created_at: u64,
}

// Stable ids keep clients on the same clip across upgrades. Built-ins have no room file or uploader.
struct Preset {
    id: Uuid,
    name: &'static str,
    audio: &'static [u8],
}

const PRESETS: &[Preset] = &[
    Preset { id: Uuid::from_u128(0xe3b4a60e_28d9_4430_a6cf_207f06050100), name: "掌声", audio: include_bytes!("sounds/applause.mp3") },
    Preset { id: Uuid::from_u128(0xe3b4a60e_28d9_4430_a6cf_207f06050101), name: "鸭叫", audio: include_bytes!("sounds/duck.mp3") },
    Preset { id: Uuid::from_u128(0xe3b4a60e_28d9_4430_a6cf_207f06050102), name: "气泡", audio: include_bytes!("sounds/bubble.mp3") },
    Preset { id: Uuid::from_u128(0xe3b4a60e_28d9_4430_a6cf_207f06050103), name: "蟋蟀", audio: include_bytes!("sounds/cricket.mp3") },
    Preset { id: Uuid::from_u128(0xe3b4a60e_28d9_4430_a6cf_207f06050104), name: "叮咚", audio: include_bytes!("sounds/bell.mp3") },
    Preset { id: Uuid::from_u128(0xe3b4a60e_28d9_4430_a6cf_207f06050105), name: "弹簧", audio: include_bytes!("sounds/spring.mp3") },
    Preset { id: Uuid::from_u128(0xe3b4a60e_28d9_4430_a6cf_207f06050106), name: "激光", audio: include_bytes!("sounds/laser.mp3") },
    Preset { id: Uuid::from_u128(0xe3b4a60e_28d9_4430_a6cf_207f06050107), name: "喇叭", audio: include_bytes!("sounds/horn.mp3") },
];

fn preset(id: Uuid) -> Option<&'static Preset> {
    PRESETS.iter().find(|clip| clip.id == id)
}

pub struct SoundboardStore {
    root: PathBuf,
}

impl Default for SoundboardStore {
    fn default() -> Self {
        Self { root: PathBuf::new() }
    }
}

impl SoundboardStore {
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }

    /// Room ids arrive from the wire: a hex directory name keeps every room's clips in their own folder.
    fn room_dir(&self, room_id: &str) -> PathBuf {
        let mut name = String::with_capacity(room_id.len() * 2);
        for byte in room_id.as_bytes() {
            use std::fmt::Write as _;
            let _ = write!(name, "{byte:02x}");
        }
        self.root.join(name)
    }

    fn meta_path(&self, room_id: &str, id: Uuid) -> PathBuf {
        self.room_dir(room_id).join(format!("{id}.json"))
    }

    fn audio_path(&self, room_id: &str, id: Uuid) -> PathBuf {
        self.room_dir(room_id).join(format!("{id}.mp3"))
    }

    fn read_meta(&self, room_id: &str, id: Uuid) -> Option<StoredSound> {
        let body = fs::read_to_string(self.meta_path(room_id, id)).ok()?;
        let sound = serde_json::from_str::<StoredSound>(&body).ok()?;
        (sound.room_id == room_id).then_some(sound)
    }

    fn all(&self, room_id: &str) -> Vec<StoredSound> {
        let Ok(entries) = fs::read_dir(self.room_dir(room_id)) else {
            return Vec::new();
        };
        let mut sounds: Vec<_> = entries
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.path().extension().and_then(|value| value.to_str()) == Some("json"))
            .filter_map(|entry| fs::read_to_string(entry.path()).ok())
            .filter_map(|body| serde_json::from_str::<StoredSound>(&body).ok())
            .filter(|sound| sound.room_id == room_id)
            .collect();
        sounds.sort_by_key(|sound| (sound.created_at, sound.id));
        sounds
    }

    fn public(sound: &StoredSound) -> SoundboardSound {
        SoundboardSound {
            id: sound.id,
            owner_id: sound.owner_id,
            name: sound.name.clone(),
            duration_ms: sound.duration_ms,
            created_at: sound.created_at,
        }
    }

    /// Every clip shared inside this room.
    pub fn list(&self, room_id: &str) -> Vec<SoundboardSound> {
        static BUILTINS: std::sync::OnceLock<Vec<SoundboardSound>> = std::sync::OnceLock::new();
        let mut sounds = BUILTINS.get_or_init(|| PRESETS.iter().map(|clip| SoundboardSound {
            id: clip.id,
            owner_id: Uuid::nil(),
            name: clip.name.to_owned(),
            duration_ms: mp3_duration_ms(clip.audio).expect("validated preset"),
            created_at: 0,
        }).collect()).clone();
        sounds.extend(self.all(room_id).iter().map(Self::public));
        sounds
    }

    fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
        let tmp = path.with_extension("tmp");
        let mut file = fs::File::create(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(tmp, path)
    }

    pub fn upload(
        &self,
        owner: Uuid,
        room_id: &str,
        id: Uuid,
        name: &str,
        audio: &str,
        now: u64,
    ) -> Result<SoundboardSound, &'static str> {
        if preset(id).is_some() { return Err("soundboard_id_conflict"); }
        if id.is_nil() {
            return Err("invalid_soundboard_audio");
        }
        let name = name.trim();
        if name.is_empty() || name.chars().count() > MAX_NAME_CHARS || name.chars().any(char::is_control) {
            return Err("invalid_soundboard_name");
        }
        if let Some(existing) = self.read_meta(room_id, id) {
            if existing.owner_id != owner {
                return Err("soundboard_id_conflict");
            }
            return Err("soundboard_exists");
        }
        let bytes = Base64::decode_vec(audio).map_err(|_| "invalid_soundboard_audio")?;
        if bytes.is_empty() || bytes.len() > SOUNDBOARD_AUDIO_BYTES {
            return Err("soundboard_too_large");
        }
        let duration_ms = mp3_duration_ms(&bytes).map_err(|_| "invalid_soundboard_audio")?;
        if duration_ms == 0 {
            return Err("invalid_soundboard_audio");
        }
        if duration_ms > SOUNDBOARD_MAX_DURATION_MS + DURATION_TOLERANCE_MS {
            return Err("soundboard_too_long");
        }
        if self.all(room_id).iter().filter(|sound| sound.owner_id == owner).count() >= MAX_SOUNDS_PER_OWNER {
            return Err("soundboard_limit");
        }
        let stored = StoredSound {
            id,
            room_id: room_id.to_owned(),
            owner_id: owner,
            name: name.to_owned(),
            duration_ms,
            created_at: now,
        };
        fs::create_dir_all(self.room_dir(room_id)).map_err(|_| "storage_failed")?;
        Self::write_atomic(&self.audio_path(room_id, id), &bytes).map_err(|_| "storage_failed")?;
        let meta = serde_json::to_vec(&stored).map_err(|_| "storage_failed")?;
        Self::write_atomic(&self.meta_path(room_id, id), &meta).map_err(|_| "storage_failed")?;
        Ok(Self::public(&stored))
    }

    /// Only the member who uploaded a clip may remove it; everyone in the room shares the rest of the list.
    pub fn delete(&self, owner: Uuid, room_id: &str, id: Uuid) -> Result<(), &'static str> {
        if preset(id).is_some() { return Err("soundboard_unavailable"); }
        let sound = self.read_meta(room_id, id).ok_or("soundboard_unavailable")?;
        if sound.owner_id != owner {
            return Err("soundboard_unavailable");
        }
        for path in [self.audio_path(room_id, id), self.meta_path(room_id, id)] {
            if let Err(error) = fs::remove_file(path) {
                if error.kind() != std::io::ErrorKind::NotFound {
                    return Err("storage_failed");
                }
            }
        }
        Ok(())
    }

    pub fn audio(&self, room_id: &str, id: Uuid) -> Result<String, &'static str> {
        if let Some(clip) = preset(id) { return Ok(Base64::encode_string(clip.audio)); }
        self.read_meta(room_id, id).ok_or("soundboard_unavailable")?;
        let bytes = fs::read(self.audio_path(room_id, id)).map_err(|_| "soundboard_unavailable")?;
        Ok(Base64::encode_string(&bytes))
    }

    pub fn name(&self, room_id: &str, id: Uuid) -> Result<String, &'static str> {
        if let Some(clip) = preset(id) { return Ok(clip.name.to_owned()); }
        let sound = self.read_meta(room_id, id).ok_or("soundboard_unavailable")?;
        Ok(sound.name)
    }
}

/// MPEG Audio Layer III duration in whole milliseconds, from the frame headers alone.
///
/// Accepts an optional ID3v2 tag, MPEG-1/2/2.5 Layer III frames, and accepts ID3v1 and zero padding.
/// Anything whose first audio bytes are not a valid Layer III frame is rejected.
pub fn mp3_duration_ms(bytes: &[u8]) -> Result<u32, &'static str> {
    let mut offset = 0usize;
    if bytes.len() >= 10 && &bytes[..3] == b"ID3" {
        if !bytes[3..5].iter().all(|byte| byte & 0x80 == 0) || !bytes[6..10].iter().all(|byte| byte & 0x80 == 0) {
            return Err("invalid_id3");
        }
        let size = ((bytes[6] as usize & 0x7F) << 21)
            | ((bytes[7] as usize & 0x7F) << 14)
            | ((bytes[8] as usize & 0x7F) << 7)
            | (bytes[9] as usize & 0x7F);
        let footer = if bytes[5] & 0x10 != 0 { 10 } else { 0 };
        offset = 10usize.saturating_add(size).saturating_add(footer);
        if offset > bytes.len() {
            return Err("invalid_id3");
        }
    }
    let mut duration = 0f64;
    let mut frames = 0u32;
    while offset + 4 <= bytes.len() {
        let header = &bytes[offset..offset + 4];
        if !(header[0] == 0xFF && header[1] & 0xE0 == 0xE0) {
            if frames == 0 {
                return Err("not_mp3");
            }
            // Check the trailer after scanning complete frames.
            break;
        }
        let version = (header[1] >> 3) & 0x03; // 0 = MPEG 2.5, 2 = MPEG 2, 3 = MPEG 1
        let layer = (header[1] >> 1) & 0x03; // 1 = Layer III
        if version == 1 || layer != 1 {
            if frames == 0 {
                return Err("not_layer3");
            }
            break;
        }
        let bitrate_index = (header[2] >> 4) & 0x0F;
        let sample_index = (header[2] >> 2) & 0x03;
        let padding = ((header[2] >> 1) & 0x01) as usize;
        if bitrate_index == 0 || bitrate_index == 15 || sample_index == 3 {
            if frames == 0 {
                return Err("invalid_frame");
            }
            break;
        }
        const MPEG1_BITRATES: [u32; 16] = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
        const MPEG2_BITRATES: [u32; 16] = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
        const MPEG1_RATES: [u32; 3] = [44_100, 48_000, 32_000];
        const MPEG2_RATES: [u32; 3] = [22_050, 24_000, 16_000];
        const MPEG25_RATES: [u32; 3] = [11_025, 12_000, 8_000];
        let (bitrate_kbps, sample_rate, samples, factor) = if version == 3 {
            (MPEG1_BITRATES[bitrate_index as usize], MPEG1_RATES[sample_index as usize], 1152u32, 144usize)
        } else if version == 2 {
            (MPEG2_BITRATES[bitrate_index as usize], MPEG2_RATES[sample_index as usize], 576u32, 72usize)
        } else {
            (MPEG2_BITRATES[bitrate_index as usize], MPEG25_RATES[sample_index as usize], 576u32, 72usize)
        };
        if bitrate_kbps == 0 || sample_rate == 0 {
            if frames == 0 {
                return Err("invalid_frame");
            }
            break;
        }
        let frame_length = (factor * (bitrate_kbps as usize) * 1000) / (sample_rate as usize) + padding;
        if frame_length < 4 || offset + frame_length > bytes.len() {
            if frames == 0 {
                return Err("truncated_frame");
            }
            // The trailer check rejects incomplete frames.
            break;
        }
        duration += f64::from(samples) * 1000.0 / f64::from(sample_rate);
        frames += 1;
        offset += frame_length;
        if duration > f64::from(SOUNDBOARD_MAX_DURATION_MS + DURATION_TOLERANCE_MS) * 4.0 {
            // Long files are rejected without scanning the whole payload.
            return Ok(f64::from(u32::MAX) as u32);
        }
    }
    if frames == 0 {
        return Err("not_mp3");
    }
    // Never let an invalid gap hide a second stream from the duration check.
    let tail = &bytes[offset..];
    let padding = if tail.len() >= 128 && tail[tail.len() - 128..].starts_with(b"TAG") {
        &tail[..tail.len() - 128]
    } else {
        tail
    };
    if padding.iter().any(|byte| *byte != 0) {
        return Err("invalid_frame");
    }
    Ok(duration.round() as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Build `count` MPEG-1 Layer III, 128 kbps, 44.1 kHz, no padding frames (417 bytes each).
    fn mp3_frames(count: usize) -> Vec<u8> {
        let mut out = Vec::new();
        for _ in 0..count {
            out.extend_from_slice(&[0xFF, 0xFB, 0x90, 0x00]);
            out.extend(std::iter::repeat_n(0u8, 417 - 4));
        }
        out
    }

    #[test]
    fn computes_duration_of_mpeg1_layer3_frames() {
        // 38 frames * 1152 / 44100 = 0.9927 s
        let bytes = mp3_frames(38);
        let duration = mp3_duration_ms(&bytes).unwrap();
        assert!((990..=996).contains(&duration), "{duration}");
    }

    #[test]
    fn accepts_id3_tag_prefix_and_trailing_id3v1() {
        let mut bytes = b"ID3\x04\x00\x00\x00\x00\x00\x0a".to_vec();
        bytes.extend(std::iter::repeat_n(0u8, 10));
        bytes.extend(mp3_frames(39));
        bytes.extend(b"TAG");
        bytes.extend(std::iter::repeat_n(0u8, 125));
        let duration = mp3_duration_ms(&bytes).unwrap();
        assert!((1010..=1025).contains(&duration), "{duration}");
    }

    #[test]
    fn rejects_hidden_stream_after_gap() {
        let mut bytes = mp3_frames(10);
        bytes.extend([0; 8]);
        bytes.extend(mp3_frames(500));
        assert!(mp3_duration_ms(&bytes).is_err());
    }

    #[test]
    fn rejects_non_mp3_and_non_layer3_audio() {
        assert_eq!(mp3_duration_ms(b"not an audio file at all"), Err("not_mp3"));
        assert!(mp3_duration_ms(b"RIFF....WAVEfmt ").is_err());
        // MPEG-1 Layer II header (layer bits 10).
        let mut layer_two = mp3_frames(1);
        layer_two[1] = 0xFD;
        assert!(mp3_duration_ms(&layer_two).is_err());
        assert!(mp3_duration_ms(&[]).is_err());
    }

    #[test]
    fn presets_work_in_fresh_rooms_and_cannot_be_overwritten_or_removed() {
        let store = SoundboardStore::default();
        let user = Uuid::new_v4();
        let mut ids = std::collections::HashSet::new();
        for clip in PRESETS {
            assert!(ids.insert(clip.id));
            assert!((100..=2_000).contains(&mp3_duration_ms(clip.audio).unwrap()));
            assert_eq!(store.name("a", clip.id).unwrap(), clip.name);
            let audio = store.audio("b", clip.id).unwrap();
            assert_eq!(Base64::decode_vec(&audio).unwrap(), clip.audio);
            assert!(store.upload(user, "a", clip.id, "custom", &audio, 42).is_err());
            assert!(store.delete(user, "b", clip.id).is_err());
        }
    }

    #[test]
    fn upload_validates_name_type_length_and_owner() {
        let directory = tempfile::tempdir().unwrap();
        let store = SoundboardStore::new(directory.path().join("soundboard"));
        let owner = Uuid::new_v4();
        let other = Uuid::new_v4();
        let id = Uuid::new_v4();
        let audio = Base64::encode_string(&mp3_frames(38));
        let (room, elsewhere) = ("room-a", "room-b");
        let sound = store.upload(owner, room, id, "  叮咚  ", &audio, 1).unwrap();
        assert_eq!(sound.name, "叮咚");
        assert_eq!(sound.owner_id, owner);
        assert_eq!(store.list(room).len(), PRESETS.len() + 1);
        assert_eq!(store.list(elsewhere).len(), PRESETS.len());
        assert_eq!(store.name(room, id).unwrap(), "叮咚");
        assert_eq!(store.audio(room, id).unwrap(), audio);
        assert_eq!(store.name(elsewhere, id), Err("soundboard_unavailable"));
        assert_eq!(store.audio(elsewhere, id), Err("soundboard_unavailable"));
        assert_eq!(store.upload(other, room, id, "x", &audio, 2).err(), Some("soundboard_id_conflict"));
        assert_eq!(store.upload(owner, room, id, "重复", &audio, 2).err(), Some("soundboard_exists"));
        assert_eq!(store.delete(other, room, id), Err("soundboard_unavailable"));
        assert_eq!(store.delete(owner, elsewhere, id), Err("soundboard_unavailable"));
        assert_eq!(store.delete(owner, room, id), Ok(()));
        assert_eq!(store.list(room).len(), PRESETS.len());
        assert_eq!(store.upload(owner, room, Uuid::new_v4(), "", &audio, 3).err(), Some("invalid_soundboard_name"));
        let long = Base64::encode_string(&mp3_frames(500));
        assert_eq!(store.upload(owner, room, Uuid::new_v4(), "长", &long, 4).err(), Some("soundboard_too_long"));
        let bad = Base64::encode_string(b"not an mp3");
        assert_eq!(store.upload(owner, room, Uuid::new_v4(), "坏", &bad, 5).err(), Some("invalid_soundboard_audio"));
    }
}
