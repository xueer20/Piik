//! Mainstream music applications playing on this Windows desktop.
//!
//! Detection joins two system views: WASAPI audio sessions name the processes that
//! are actually rendering sound, and the System Media Transport Controls expose the
//! track each media session is playing. Only processes with a live audio session or
//! a media session are offered, so the list reflects what the person can share.
use super::windows::creation_time;
use super::{MusicApp, Target, TargetKind};
use anyhow::Result;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Once;
use std::task::{Context, Poll, Waker};
use wasapi::{DeviceEnumerator, Direction, SessionState};
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSessionManager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus,
};
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};
use windows_capture::window::Window;

#[derive(Debug, PartialEq, Eq)]
struct Known {
    key: &'static str,
    label: &'static str,
    stems: &'static [&'static str],
}

/// Mainstream desktop music applications recognized by executable name or media app id.
const KNOWN: &[Known] = &[
    Known { key: "netease", label: "网易云音乐", stems: &["cloudmusic", "neteasecloudmusic"] },
    Known { key: "qqmusic", label: "QQ音乐", stems: &["qqmusic"] },
    Known { key: "applemusic", label: "Apple Music", stems: &["applemusic", "itunes"] },
    Known { key: "spotify", label: "Spotify", stems: &["spotify"] },
    Known { key: "kugou", label: "酷狗音乐", stems: &["kugou", "kgmusic"] },
    Known { key: "kuwo", label: "酷我音乐", stems: &["kwmusic", "kuwo"] },
    Known { key: "migu", label: "咪咕音乐", stems: &["migu", "migumusic"] },
    Known { key: "soda", label: "汽水音乐", stems: &["soda", "sodamusic"] },
    Known { key: "qianqian", label: "千千音乐", stems: &["qianqian", "ttplayer"] },
];

fn known_for_stem(stem: &str) -> Option<&'static Known> {
    let stem = stem.to_ascii_lowercase();
    KNOWN.iter().find(|known| known.stems.iter().any(|value| *value == stem))
}

fn known_for_aumid(aumid: &str) -> Option<&'static Known> {
    let aumid = aumid.to_ascii_lowercase();
    KNOWN.iter().find(|known| known.stems.iter().any(|value| aumid.contains(value)))
}

fn friendly_label(stem: &str) -> String {
    match stem.to_ascii_lowercase().as_str() {
        "msedge" => "Microsoft Edge".into(),
        "chrome" => "Google Chrome".into(),
        "firefox" => "Firefox".into(),
        "brave" => "Brave".into(),
        "opera" => "Opera".into(),
        other => other.into(),
    }
}

/// Hosts and shells that render audio but are not applications a person would share as music.
const EXCLUDED_STEMS: &[&str] = &[
    "msedgewebview2", "piik-app", "strata-desktop", "applicationframehost", "systemsettings",
    "textinputhost", "searchhost", "startmenuexperiencehost", "shellexperiencehost",
    "sihost", "taskhostw", "explorer", "dwm", "audiodg", "cloudmusic_reporter",
];

fn excluded_stem(stem: &str) -> bool {
    EXCLUDED_STEMS.contains(&stem) || stem.starts_with("piik")
}

/// The visible top-level window title of each process, the usual desktop now-playing line
/// for music players that do not publish a system media session.
fn window_titles() -> BTreeMap<u32, String> {
    let mut titles = BTreeMap::<u32, String>::new();
    let Ok(windows) = Window::enumerate() else { return titles };
    for window in windows {
        let Ok(pid) = window.process_id() else { continue };
        if pid == std::process::id() {
            continue;
        }
        let Ok(title) = window.title() else { continue };
        let title = title.trim();
        if title.is_empty() {
            continue;
        }
        let slot = titles.entry(pid).or_default();
        if title.chars().count() > slot.chars().count() {
            *slot = title.to_owned();
        }
    }
    titles
}

/// Run a WinRT future to completion on the current blocking thread.
fn block_on<F: std::future::Future>(future: F) -> F::Output {
    let waker = Waker::noop();
    let mut context = Context::from_waker(waker);
    let mut future = std::pin::pin!(future);
    loop {
        match future.as_mut().poll(&mut context) {
            Poll::Ready(value) => return value,
            Poll::Pending => std::thread::yield_now(),
        }
    }
}

fn ensure_winrt() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        // An MTA already established by the App reports S_FALSE or a mode error; both are fine.
        let _ = unsafe { RoInitialize(RO_INIT_MULTITHREADED) };
    });
}

#[derive(Debug)]
struct MediaSession {
    aumid: String,
    playing: bool,
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
}

fn media_sessions() -> Vec<MediaSession> {
    ensure_winrt();
    block_on(async {
        let mut sessions = Vec::new();
        let Ok(operation) = GlobalSystemMediaTransportControlsSessionManager::RequestAsync() else {
            return sessions;
        };
        let Ok(manager) = operation.await else { return sessions };
        let Ok(list) = manager.GetSessions() else { return sessions };
        let Ok(count) = list.Size() else { return sessions };
        for index in 0..count {
            let Ok(session) = list.GetAt(index) else { continue };
            let aumid = session
                .SourceAppUserModelId()
                .map(|value| value.to_string_lossy())
                .unwrap_or_default();
            if aumid.is_empty() {
                continue;
            }
            let status = session
                .GetPlaybackInfo()
                .and_then(|info| info.PlaybackStatus())
                .unwrap_or(GlobalSystemMediaTransportControlsSessionPlaybackStatus::Closed);
            let playing = status == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing;
            let paused = status == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Paused;
            let (title, artist, album) = match session.TryGetMediaPropertiesAsync() {
                Ok(operation) => match operation.await {
                    Ok(properties) => {
                        let text = |value: windows::core::Result<windows::core::HSTRING>| {
                            value
                                .map(|value| value.to_string_lossy().trim().to_owned())
                                .ok()
                                .filter(|value| !value.is_empty())
                        };
                        (
                            text(properties.Title()),
                            text(properties.Artist()),
                            text(properties.AlbumTitle()),
                        )
                    }
                    Err(_) => (None, None, None),
                },
                Err(_) => (None, None, None),
            };
            let has_metadata = title.is_some() || artist.is_some();
            if !playing && !paused && !has_metadata {
                continue;
            }
            sessions.push(MediaSession { aumid, playing, title, artist, album });
        }
        sessions
    })
}

/// A WASAPI audio session's process and whether it is currently rendering audio.
fn audio_sessions() -> Vec<(u32, bool)> {
    let _ = wasapi::initialize_mta();
    let result = (|| -> Result<Vec<(u32, bool)>> {
        let devices = DeviceEnumerator::new()?;
        let device = devices.get_default_device(Direction::Render)?;
        let manager = device.get_iaudiosessionmanager()?;
        let sessions = manager.get_audiosessionenumerator()?;
        let count = sessions.get_count()?;
        let mut found = BTreeMap::<u32, bool>::new();
        for index in 0..count {
            let Ok(session) = sessions.get_session(index) else { continue };
            let Ok(pid) = session.get_process_id() else { continue };
            if pid == 0 || pid == 4 || pid == std::process::id() {
                continue;
            }
            let active = matches!(session.get_state(), Ok(SessionState::Active));
            *found.entry(pid).or_insert(false) |= active;
        }
        Ok(found.into_iter().collect())
    })();
    let _ = result.as_ref();
    result.unwrap_or_default()
}

fn exe_stem(path: &str) -> String {
    let name = path.rsplit(['\\', '/']).next().unwrap_or(path);
    let stem = name.strip_suffix(".exe").or_else(|| name.strip_suffix(".EXE")).unwrap_or(name);
    stem.to_ascii_lowercase()
}

/// Every running process as (pid, lowercase executable stem).
fn running_processes() -> Vec<(u32, String)> {
    let mut processes = Vec::new();
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return processes;
        };
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        if Process32FirstW(snapshot, &mut entry).is_ok() {
            loop {
                let length = entry
                    .szExeFile
                    .iter()
                    .position(|value| *value == 0)
                    .unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..length]);
                let stem = exe_stem(&name);
                let pid = entry.th32ProcessID;
                if pid != 0 && pid != 4 && pid != std::process::id() && !stem.is_empty() {
                    processes.push((pid, stem));
                }
                if Process32NextW(snapshot, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snapshot);
    }
    processes
}

struct Group {
    app: String,
    label: String,
    recognized: bool,
    pids: Vec<u32>,
    playing: bool,
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
}

/// Running applications that are rendering audio or have a media session, recognized music apps first.
pub fn music_apps() -> Result<Vec<MusicApp>> {
    let sessions = audio_sessions();
    let media = media_sessions();
    let processes = running_processes();
    let titles = window_titles();
    let mut groups: BTreeMap<String, Group> = BTreeMap::new();

    // Recognized music applications are listed while running, whether or not they are playing now.
    for known in KNOWN {
        let pids: Vec<u32> = processes
            .iter()
            .filter(|(_, stem)| known.stems.contains(&stem.as_str()))
            .map(|(pid, _)| *pid)
            .collect();
        if pids.is_empty() {
            continue;
        }
        let active = pids.iter().any(|pid| sessions.iter().any(|(session, on)| session == pid && *on));
        let matched = media.iter().find(|session| session.playing && known_for_aumid(&session.aumid).is_some_and(|found| found.key == known.key))
            .or_else(|| media.iter().find(|session| known_for_aumid(&session.aumid).is_some_and(|found| found.key == known.key)));
        let playing = active || matched.is_some_and(|session| session.playing);
        let representative = pids.iter().copied().find(|pid| sessions.iter().any(|(session, on)| session == pid && *on))
            .or_else(|| pids.first().copied());
        let window_title = representative.and_then(|pid| titles.get(&pid).cloned());
        groups.insert(known.key.into(), Group {
            app: known.key.into(),
            label: known.label.into(),
            recognized: true,
            pids,
            playing,
            title: matched.and_then(|session| session.title.clone()).or(window_title),
            artist: matched.and_then(|session| session.artist.clone()),
            album: matched.and_then(|session| session.album.clone()),
        });
    }

    // Other applications appear only while they are actually rendering audio or reporting a playing media session.
    let mut other_keys = BTreeSet::new();
    for (pid, active) in &sessions {
        if !*active {
            continue;
        }
        let Some((_, stem)) = processes.iter().find(|(candidate, _)| candidate == pid) else { continue };
        if known_for_stem(stem).is_some() || excluded_stem(stem) {
            continue;
        }
        other_keys.insert(stem.clone());
    }
    for session in &media {
        if !session.playing {
            continue;
        }
        if let Some((_, stem)) = processes.iter().find(|(_, stem)| {
            session.aumid.to_ascii_lowercase().contains(stem.as_str()) && known_for_stem(stem).is_none() && !excluded_stem(stem)
        }) {
            other_keys.insert(stem.clone());
        }
    }
    for key in other_keys {
        let pids: Vec<u32> = processes.iter().filter(|(_, stem)| *stem == key).map(|(pid, _)| *pid).collect();
        if pids.is_empty() {
            continue;
        }
        let active = pids.iter().any(|pid| sessions.iter().any(|(session, on)| session == pid && *on));
        let matched = media.iter().find(|session| session.playing && session.aumid.to_ascii_lowercase().contains(&key))
            .or_else(|| media.iter().find(|session| session.aumid.to_ascii_lowercase().contains(&key)));
        let playing = active || matched.is_some_and(|session| session.playing);
        if !playing && matched.is_none() {
            continue;
        }
        groups.insert(key.clone(), Group {
            app: key.clone(),
            label: friendly_label(&key),
            recognized: false,
            pids,
            playing,
            title: matched.and_then(|session| session.title.clone()),
            artist: matched.and_then(|session| session.artist.clone()),
            album: matched.and_then(|session| session.album.clone()),
        });
    }

    let mut apps = Vec::new();
    for group in groups.into_values() {
        // The process holding the active audio session is the one to capture; otherwise the first running one.
        let pid = group
            .pids
            .iter()
            .copied()
            .find(|pid| sessions.iter().any(|(session, on)| session == pid && *on))
            .or_else(|| group.pids.first().copied());
        let Some(pid) = pid else { continue };
        let Ok(created) = creation_time(pid) else { continue };
        let label = group.label.clone();
        apps.push(MusicApp {
            app: group.app,
            label: label.clone(),
            recognized: group.recognized,
            playing: group.playing,
            title: group.title,
            artist: group.artist,
            album: group.album,
            target: Target {
                kind: TargetKind::Application,
                source_id: pid.to_string(),
                title: label,
                pid,
                creation_time: Some(created.to_string()),
            },
        });
    }
    apps.sort_by(|left, right| {
        right
            .recognized
            .cmp(&left.recognized)
            .then_with(|| right.playing.cmp(&left.playing))
            .then_with(|| left.label.cmp(&right.label))
    });
    Ok(apps)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_music_apps_match_by_executable_and_media_id() {
        assert_eq!(known_for_stem("cloudmusic").map(|known| known.key), Some("netease"));
        assert_eq!(known_for_stem("QQMusic").map(|known| known.key), Some("qqmusic"));
        assert_eq!(known_for_stem("applemusic").map(|known| known.key), Some("applemusic"));
        assert_eq!(known_for_stem("spotify").map(|known| known.key), Some("spotify"));
        assert_eq!(known_for_stem("notepad"), None);
        assert_eq!(known_for_aumid("cloudmusic.exe").map(|known| known.key), Some("netease"));
        assert_eq!(known_for_aumid("AppleInc.AppleMusicWin_nzyj5cx40ttqa!App").map(|known| known.key), Some("applemusic"));
        assert_eq!(known_for_aumid("MSEdge").map(|known| known.key), None);
    }

    #[test]
    fn process_image_stems_drop_directories_and_extension() {
        assert_eq!(exe_stem(r"C:\Program Files\NetEase\CloudMusic\cloudmusic.exe"), "cloudmusic");
        assert_eq!(exe_stem("/usr/bin/QQMusic.EXE"), "qqmusic");
        assert_eq!(exe_stem("spotify"), "spotify");
    }

    #[test]
    #[ignore = "requires a Windows desktop with music applications"]
    fn actual_music_apps_list_running_applications() -> Result<()> {
        let apps = music_apps()?;
        assert!(apps.iter().all(|app| app.target.pid > 0 && app.target.kind == TargetKind::Application));
        Ok(())
    }
}
