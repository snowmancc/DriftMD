//! Turning a YouTube video into a note: DriftMD reads the video's details and
//! captions (the agent cannot), writes the note with its properties and the
//! full transcript, and leaves the summary to the agent.
//!
//! YouTube offers captions of other people's videos only through its own
//! pages, so this reads what its web player reads. It may stop working when
//! YouTube changes; then it says so instead of writing a wrong note.

use crate::http;
use serde::Serialize;
use serde_json::Value;

#[derive(Debug, PartialEq)]
pub enum UrlProblem {
    Playlist,
    NotYouTube,
}

impl UrlProblem {
    pub fn message(&self) -> &'static str {
        match self {
            UrlProblem::Playlist => "這是播放清單的網址。目前一次只支援一支影片，請貼上單一影片的網址。",
            UrlProblem::NotYouTube => "無法辨識這個網址。請貼上 YouTube 影片的網址，例如 https://www.youtube.com/watch?v=…",
        }
    }
}

fn is_id(text: &str) -> bool {
    text.len() == 11 && text.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn query_value<'a>(query: &'a str, key: &str) -> Option<&'a str> {
    query
        .split('&')
        .find_map(|pair| pair.strip_prefix(key).and_then(|rest| rest.strip_prefix('=')))
}

/// The video's id in a YouTube address.
pub fn video_id(url: &str) -> Result<String, UrlProblem> {
    let text = url.trim();
    let rest = text
        .strip_prefix("https://")
        .or_else(|| text.strip_prefix("http://"))
        .unwrap_or(text);
    let (host, path) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
    let host = host.to_lowercase();
    let host = host.strip_prefix("www.").or_else(|| host.strip_prefix("m.")).unwrap_or(&host);
    let (path, query) = match path.find('?') {
        Some(i) => (&path[..i], &path[i + 1..]),
        None => (path, ""),
    };
    let query = query.split('#').next().unwrap_or("");
    let found = match host {
        "youtu.be" => path.trim_start_matches('/').split('/').next().map(str::to_string),
        "youtube.com" | "music.youtube.com" | "youtube-nocookie.com" => {
            if path == "/watch" {
                query_value(query, "v").map(str::to_string)
            } else if let Some(rest) = ["/shorts/", "/live/", "/embed/", "/v/"].iter().find_map(|p| path.strip_prefix(p)) {
                rest.split('/').next().map(str::to_string)
            } else if path == "/playlist" {
                return Err(UrlProblem::Playlist);
            } else {
                None
            }
        }
        _ => None,
    };
    match found {
        Some(id) if is_id(&id) => Ok(id),
        _ => Err(UrlProblem::NotYouTube),
    }
}

/// The JSON object that follows `marker` in a page, found by matching braces.
pub fn json_after<'a>(page: &'a str, marker: &str) -> Option<&'a str> {
    let at = page.find(marker)? + marker.len();
    let start = at + page[at..].find('{')?;
    let bytes = page.as_bytes();
    let (mut depth, mut in_string, mut escaped) = (0i32, false, false);
    for (i, &b) in bytes.iter().enumerate().skip(start) {
        if in_string {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_string = false;
            }
            continue;
        }
        match b {
            b'"' => in_string = true,
            b'{' => depth += 1,
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(&page[start..=i]);
                }
            }
            _ => {}
        }
    }
    None
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub language: String,
    pub name: String,
    /// Made by YouTube's speech recognition rather than the uploader.
    pub auto: bool,
    #[serde(skip)]
    pub url: String,
}

fn text_of(value: &Value) -> String {
    if let Some(s) = value.get("simpleText").and_then(Value::as_str) {
        return s.to_string();
    }
    value
        .get("runs")
        .and_then(Value::as_array)
        .map(|runs| runs.iter().filter_map(|r| r.get("text").and_then(Value::as_str)).collect())
        .unwrap_or_default()
}

pub fn caption_tracks(player: &Value) -> Vec<Track> {
    player
        .pointer("/captions/playerCaptionsTracklistRenderer/captionTracks")
        .and_then(Value::as_array)
        .map(|tracks| {
            tracks
                .iter()
                .filter_map(|t| {
                    Some(Track {
                        language: t.get("languageCode")?.as_str()?.to_string(),
                        name: t.get("name").map(text_of).unwrap_or_default(),
                        auto: t.get("kind").and_then(Value::as_str) == Some("asr"),
                        url: t.get("baseUrl")?.as_str()?.to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// The captions to use: the uploader's own in the video's language (the
/// language of the automatic captions, which follow the speech), then any of
/// the uploader's, then the automatic ones.
pub fn choose_track(tracks: &[Track]) -> Option<Track> {
    let spoken = tracks.iter().find(|t| t.auto).map(|t| t.language.clone());
    let base = |lang: &str| lang.split('-').next().unwrap_or(lang).to_lowercase();
    if let Some(spoken) = &spoken {
        if let Some(t) = tracks.iter().find(|t| !t.auto && base(&t.language) == base(spoken)) {
            return Some(t.clone());
        }
    }
    tracks
        .iter()
        .find(|t| !t.auto)
        .or_else(|| tracks.iter().find(|t| t.auto))
        .cloned()
}

/// Why a video cannot be used, from what the player says, or None when it can.
pub fn unusable_reason(player: &Value) -> Option<String> {
    let status = player.pointer("/playabilityStatus/status").and_then(Value::as_str).unwrap_or("");
    let reason = player
        .pointer("/playabilityStatus/reason")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let live = player.pointer("/videoDetails/isLive").and_then(Value::as_bool) == Some(true)
        || player.pointer("/videoDetails/isUpcoming").and_then(Value::as_bool) == Some(true);
    match status {
        "OK" if live => Some("影片正在直播或尚未開始，直播結束後才有完整的字幕".to_string()),
        "OK" => None,
        "LOGIN_REQUIRED" if reason.contains("private") || reason.contains("私人") => Some("這是私人影片".to_string()),
        "LOGIN_REQUIRED" => Some(format!("需要登入才能觀看（可能有年齡限制）{}", detail(&reason))),
        "ERROR" => Some(format!("影片不存在或已被移除{}", detail(&reason))),
        "UNPLAYABLE" if reason.contains("member") || reason.contains("會員") => {
            Some(format!("會員限定影片{}", detail(&reason)))
        }
        "UNPLAYABLE" => Some(format!("影片無法播放{}", detail(&reason))),
        "LIVE_STREAM_OFFLINE" => Some("直播尚未開始".to_string()),
        "" => Some("讀不到影片的資訊".to_string()),
        other => Some(format!("影片目前無法使用（{other}）{}", detail(&reason))),
    }
}

fn detail(reason: &str) -> String {
    if reason.is_empty() {
        String::new()
    } else {
        format!("：{reason}")
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Chapter {
    pub start_ms: u64,
    pub title: String,
}

/// Chapters the uploader marked, from the page's data.
pub fn chapters(data: &Value) -> Vec<Chapter> {
    fn walk(value: &Value, out: &mut Vec<Chapter>) {
        match value {
            Value::Object(map) => {
                if let Some(ch) = map.get("chapterRenderer") {
                    let title = ch.get("title").map(text_of).unwrap_or_default();
                    if let Some(start) = ch.get("timeRangeStartMillis").and_then(Value::as_u64) {
                        if !out.iter().any(|c| c.start_ms == start) {
                            out.push(Chapter { start_ms: start, title });
                        }
                    }
                }
                for v in map.values() {
                    walk(v, out);
                }
            }
            Value::Array(list) => list.iter().for_each(|v| walk(v, out)),
            _ => {}
        }
    }
    let mut out = Vec::new();
    walk(data, &mut out);
    out.sort_by_key(|c| c.start_ms);
    out
}

#[derive(Debug, Clone, PartialEq)]
pub struct Line {
    pub start_ms: u64,
    pub text: String,
}

fn decode_entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        let after = &rest[i..];
        let end = after.find(';').filter(|e| *e <= 10);
        let decoded = end.and_then(|e| {
            let name = &after[1..e];
            let ch = match name {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" | "#39" => Some('\''),
                "nbsp" => Some(' '),
                _ if name.starts_with("#x") => u32::from_str_radix(&name[2..], 16).ok().and_then(char::from_u32),
                _ if name.starts_with('#') => name[1..].parse().ok().and_then(char::from_u32),
                _ => None,
            };
            ch.map(|c| (c, e))
        });
        match decoded {
            Some((c, e)) => {
                out.push(c);
                rest = &after[e + 1..];
            }
            None => {
                out.push('&');
                rest = &after[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

fn attr(tag: &str, name: &str) -> Option<String> {
    let at = tag.find(&format!(" {name}=\""))? + name.len() + 3;
    let end = tag[at..].find('"')? + at;
    Some(tag[at..end].to_string())
}

/// The caption lines of a timed-text document, in either of the two formats
/// YouTube serves (`<text start="1.5">` in seconds, `<p t="1500">` in ms).
pub fn parse_captions(xml: &str) -> Vec<Line> {
    let mut lines = Vec::new();
    for (open, close, in_ms) in [("<text", "</text>", false), ("<p ", "</p>", true)] {
        let mut rest = xml;
        while let Some(i) = rest.find(open) {
            let after = &rest[i..];
            let Some(tag_end) = after.find('>') else { break };
            let tag = &after[..tag_end];
            if tag.ends_with('/') {
                rest = &after[tag_end + 1..];
                continue;
            }
            let Some(close_at) = after.find(close) else { break };
            let inner = &after[tag_end + 1..close_at];
            rest = &after[close_at + close.len()..];
            let start = if in_ms {
                attr(tag, "t").and_then(|t| t.parse::<u64>().ok())
            } else {
                attr(tag, "start").and_then(|t| t.parse::<f64>().ok()).map(|s| (s * 1000.0).round() as u64)
            };
            // Words may be wrapped in their own tags (`<s>`); keep the text.
            let mut text = String::new();
            let mut in_tag = false;
            for c in inner.chars() {
                match c {
                    '<' => in_tag = true,
                    '>' => in_tag = false,
                    _ if !in_tag => text.push(c),
                    _ => {}
                }
            }
            let text = decode_entities(&decode_entities(&text)).replace('\n', " ").trim().to_string();
            if let (Some(start_ms), false) = (start, text.is_empty()) {
                lines.push(Line { start_ms, text });
            }
        }
        if !lines.is_empty() {
            break;
        }
    }
    lines
}

/// `1:02:03` or `2:03`.
pub fn clock(ms: u64) -> String {
    let s = ms / 1000;
    let (h, m, s) = (s / 3600, (s % 3600) / 60, s % 60);
    if h > 0 {
        format!("{h}:{m:02}:{s:02}")
    } else {
        format!("{m}:{s:02}")
    }
}

pub fn watch_url(id: &str) -> String {
    format!("https://www.youtube.com/watch?v={id}")
}

/// A timestamp that opens the video at that moment.
pub fn stamp(id: &str, ms: u64) -> String {
    format!("[{}]({}&t={}s)", clock(ms), watch_url(id), ms / 1000)
}

fn ends_sentence(text: &str) -> bool {
    text.trim_end().ends_with(['.', '?', '!', '。', '？', '！', '…', '"', '」'])
}

/// The full transcript, unchanged, in readable paragraphs of about a minute,
/// each starting with a timestamp; under the chapters' headings if any.
pub fn transcript_markdown(id: &str, lines: &[Line], chapters: &[Chapter]) -> String {
    let mut out = String::new();
    let mut chapter = 0;
    let mut paragraph: Vec<&str> = Vec::new();
    let mut started = 0u64;
    let flush = |out: &mut String, paragraph: &mut Vec<&str>, started: u64| {
        if paragraph.is_empty() {
            return;
        }
        let spaced = paragraph.iter().any(|t| t.is_ascii());
        let text = paragraph.join(if spaced { " " } else { "" });
        out.push_str(&format!("{} {}\n\n", stamp(id, started), text));
        paragraph.clear();
    };
    for line in lines {
        let next_chapter = chapters.get(chapter).filter(|c| line.start_ms >= c.start_ms);
        if let Some(c) = next_chapter {
            flush(&mut out, &mut paragraph, started);
            out.push_str(&format!("### {} {}\n\n", stamp(id, c.start_ms), c.title));
            chapter += 1;
            while chapters.get(chapter).is_some_and(|c| line.start_ms >= c.start_ms) {
                chapter += 1;
            }
        }
        if paragraph.is_empty() {
            started = line.start_ms;
        }
        paragraph.push(&line.text);
        let long = line.start_ms.saturating_sub(started) >= 60_000;
        if (long && ends_sentence(&line.text)) || line.start_ms.saturating_sub(started) >= 120_000 {
            flush(&mut out, &mut paragraph, started);
        }
    }
    flush(&mut out, &mut paragraph, started);
    out.trim_end().to_string()
}

/// A file name from a video's title: characters Windows does not allow are
/// dropped, and it is kept to a sensible length.
pub fn file_name(title: &str) -> String {
    let cleaned: String = title
        .chars()
        .map(|c| if c.is_control() || r#"\/:*?"<>|"#.contains(c) { ' ' } else { c })
        .collect();
    let mut name: String = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    name = name.trim_matches(['.', ' ']).to_string();
    if name.chars().count() > 80 {
        name = name.chars().take(80).collect::<String>().trim_end().to_string();
    }
    if name.is_empty() {
        "YouTube 影片".to_string()
    } else {
        name
    }
}

/// Everything known about a video.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Video {
    pub id: String,
    pub url: String,
    pub title: String,
    pub channel: String,
    pub length_seconds: u64,
    /// Why it cannot be used; None when it can.
    pub problem: Option<String>,
    /// The captions that will be used.
    pub track: Option<Track>,
    pub tracks: Vec<Track>,
    pub chapters: Vec<Chapter>,
    #[serde(skip)]
    pub lines: Vec<Line>,
}

fn yaml(value: &str) -> String {
    let flat = value.replace(['\r', '\n'], " ");
    let flat = flat.trim();
    let risky = flat.starts_with(['[', '{', '&', '*', '!', '|', '>', '%', '@', '`', '"', '\'', '#', '-', '?'])
        || flat.contains(": ")
        || flat.contains(" #")
        || flat.ends_with(':');
    if risky {
        format!("\"{}\"", flat.replace('\\', "\\\\").replace('"', "\\\""))
    } else {
        flat.to_string()
    }
}

/// The note DriftMD writes: properties, headings for the agent to fill in,
/// and the transcript.
pub fn note_text(video: &Video, today: &str) -> String {
    let track = video.track.as_ref();
    let mut out = vec![
        "---".to_string(),
        "類型: 影片".to_string(),
        format!("出處: {}", video.url),
        format!("標題: {}", yaml(&video.title)),
        format!("頻道: {}", yaml(&video.channel)),
        format!("長度: {}", clock(video.length_seconds * 1000)),
        format!("字幕語言: {}", yaml(&track.map(|t| t.language.clone()).unwrap_or_default())),
        format!("字幕種類: {}", if track.is_some_and(|t| t.auto) { "自動" } else { "上傳" }),
        format!("取得日期: {today}"),
        "---".to_string(),
        String::new(),
        format!("# {}", video.title.trim()),
        String::new(),
        format!(
            "{}・{}・[在 YouTube 觀看]({}){}",
            video.channel.trim(),
            clock(video.length_seconds * 1000),
            video.url,
            if track.is_some_and(|t| t.auto) { "・字幕為自動字幕" } else { "" }
        ),
        String::new(),
        "## 摘要".to_string(),
        String::new(),
        PENDING.to_string(),
        String::new(),
        "## 重點".to_string(),
        String::new(),
        PENDING.to_string(),
        String::new(),
        "## 影片提到的資源".to_string(),
        String::new(),
        PENDING.to_string(),
        String::new(),
        "## 逐字稿".to_string(),
        String::new(),
    ];
    if let Some(t) = track {
        out.push(format!(
            "以下是影片的字幕原文（{}，{}），未經改寫或翻譯。",
            if t.name.is_empty() { t.language.clone() } else { t.name.clone() },
            if t.auto { "自動產生" } else { "上傳者提供" }
        ));
        out.push(String::new());
    }
    out.push(transcript_markdown(&video.id, &video.lines, &video.chapters));
    out.push(String::new());
    out.join("\n")
}

/// What the headings to be filled in say until the agent has.
pub const PENDING: &str = "（agent 整理中…）";

/// Notes under `roots` already made from this video: their 出處 names it.
pub fn notes_for(id: &str, roots: &[String]) -> Vec<String> {
    fn walk(dir: &std::path::Path, id: &str, out: &mut Vec<String>) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else { continue };
            let path = entry.path();
            if kind.is_dir() && !crate::tree::is_ignored_dir(&entry.file_name().to_string_lossy()) {
                walk(&path, id, out);
            } else if kind.is_file() && crate::fsops::is_markdown(&path) {
                let Ok(bytes) = std::fs::read(&path) else { continue };
                let head = String::from_utf8_lossy(&bytes[..bytes.len().min(4096)]).to_string();
                let front = head.strip_prefix('\u{feff}').unwrap_or(&head);
                if !front.starts_with("---") {
                    continue;
                }
                let names_it = front
                    .lines()
                    .skip(1)
                    .take_while(|l| l.trim_end() != "---")
                    .any(|l| l.starts_with("出處:") && l.contains(id));
                if names_it {
                    out.push(path.to_string_lossy().to_string());
                }
            }
        }
    }
    let mut out = Vec::new();
    for root in roots {
        walk(std::path::Path::new(root), id, &mut out);
    }
    out
}

/// A file in `dir` named after the title that does not exist yet.
pub fn free_note_path(dir: &std::path::Path, title: &str) -> std::path::PathBuf {
    let base = file_name(title);
    let mut n = 1;
    loop {
        let name = if n == 1 { format!("{base}.md") } else { format!("{base} ({n}).md") };
        let path = dir.join(name);
        if !path.exists() {
            return path;
        }
        n += 1;
    }
}

const PAGE_HEADERS: [(&str, &str); 2] = [("Accept-Language", "zh-TW,zh;q=0.9,en;q=0.8"), ("Cookie", "CONSENT=YES+1")];

/// Read a video's details, and its captions when it can be used. Errors are
/// about getting there (no network, YouTube refusing); a video that cannot
/// be used is a `Video` with a `problem`.
pub fn fetch(id: &str) -> Result<Video, String> {
    let page = http::request("GET", &format!("{}&hl=zh-TW", watch_url(id)), &PAGE_HEADERS, None)
        .map_err(|e| format!("無法連線到 YouTube：{e}"))?;
    if page.status != 200 {
        return Err(format!("YouTube 回應了錯誤（{}），請稍後再試", page.status));
    }
    let html = page.text();
    let initial = json_after(&html, "ytInitialPlayerResponse = ")
        .and_then(|j| serde_json::from_str::<Value>(j).ok())
        .unwrap_or(Value::Null);
    let data = json_after(&html, "ytInitialData = ")
        .and_then(|j| serde_json::from_str::<Value>(j).ok())
        .unwrap_or(Value::Null);

    // The player as YouTube's Android app asks for it: its caption addresses
    // work without the web player's extra tokens.
    let key = html
        .split("\"INNERTUBE_API_KEY\":\"")
        .nth(1)
        .and_then(|rest| rest.split('"').next())
        .unwrap_or("")
        .to_string();
    let mut player = initial.clone();
    if !key.is_empty() {
        let body = serde_json::json!({
            "context": { "client": { "clientName": "ANDROID", "clientVersion": "20.10.38", "hl": "zh-TW" } },
            "videoId": id,
        })
        .to_string();
        if let Ok(resp) = http::request(
            "POST",
            &format!("https://www.youtube.com/youtubei/v1/player?key={key}&prettyPrint=false"),
            &[("Content-Type", "application/json")],
            Some(body.as_bytes()),
        ) {
            if let Ok(value) = serde_json::from_slice::<Value>(&resp.body) {
                if value.get("playabilityStatus").is_some() {
                    player = value;
                }
            }
        }
    }

    let details = |pointer: &str| {
        player
            .pointer(pointer)
            .or_else(|| initial.pointer(pointer))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };
    let mut video = Video {
        id: id.to_string(),
        url: watch_url(id),
        title: details("/videoDetails/title"),
        channel: details("/videoDetails/author"),
        length_seconds: details("/videoDetails/lengthSeconds").parse().unwrap_or(0),
        problem: unusable_reason(&player),
        tracks: caption_tracks(&player),
        track: None,
        chapters: chapters(&data),
        lines: Vec::new(),
    };
    if video.problem.is_some() {
        return Ok(video);
    }
    let Some(track) = choose_track(&video.tracks) else {
        video.problem = Some("這支影片沒有任何字幕（包括自動字幕）".to_string());
        return Ok(video);
    };
    let caption_url = track.url.replace("&fmt=srv3", "");
    let captions = http::request("GET", &caption_url, &PAGE_HEADERS, None)
        .map_err(|e| format!("無法取得字幕：{e}"))?;
    let lines = parse_captions(&captions.text());
    if lines.is_empty() {
        video.problem = Some("暫時無法取得字幕（YouTube 沒有提供內容，可能是它改變了提供字幕的方式）".to_string());
        return Ok(video);
    }
    video.lines = lines;
    video.track = Some(track);
    Ok(video)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn video_ids_are_found_in_the_usual_addresses() {
        for url in [
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "youtube.com/watch?feature=share&v=dQw4w9WgXcQ&t=42s",
            "https://m.youtube.com/watch?v=dQw4w9WgXcQ",
            "https://youtu.be/dQw4w9WgXcQ?si=abc",
            "https://www.youtube.com/shorts/dQw4w9WgXcQ",
            "https://www.youtube.com/live/dQw4w9WgXcQ?feature=x",
            "https://www.youtube.com/embed/dQw4w9WgXcQ",
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123",
        ] {
            assert_eq!(video_id(url), Ok("dQw4w9WgXcQ".to_string()), "{url}");
        }
        assert_eq!(video_id("https://www.youtube.com/playlist?list=PL123"), Err(UrlProblem::Playlist));
        for url in ["https://vimeo.com/123", "https://www.youtube.com/@channel", "not a url", "https://youtu.be/short"] {
            assert_eq!(video_id(url), Err(UrlProblem::NotYouTube), "{url}");
        }
    }

    #[test]
    fn json_is_cut_out_of_a_page() {
        let page = r#"<script>var ytInitialPlayerResponse = {"a":{"b":"}{\"x"},"c":[1,{"d":2}]};var other = 1;</script>"#;
        let json = json_after(page, "ytInitialPlayerResponse = ").unwrap();
        let value: Value = serde_json::from_str(json).unwrap();
        assert_eq!(value["c"][1]["d"], 2);
        assert!(json_after(page, "missing").is_none());
    }

    fn player(status: &str, reason: &str) -> Value {
        serde_json::json!({
            "playabilityStatus": { "status": status, "reason": reason },
            "videoDetails": { "title": "T", "author": "A", "lengthSeconds": "125" },
            "captions": { "playerCaptionsTracklistRenderer": { "captionTracks": [
                { "baseUrl": "https://x/a", "languageCode": "en", "kind": "asr", "name": { "simpleText": "English (auto-generated)" } },
                { "baseUrl": "https://x/b", "languageCode": "zh-TW", "name": { "runs": [{ "text": "中文（台灣）" }] } },
                { "baseUrl": "https://x/c", "languageCode": "en-US", "name": { "simpleText": "English" } }
            ] } }
        })
    }

    #[test]
    fn the_uploaders_captions_in_the_spoken_language_come_first() {
        let tracks = caption_tracks(&player("OK", ""));
        assert_eq!(tracks.len(), 3);
        assert_eq!(choose_track(&tracks).unwrap().url, "https://x/c");
        let only_auto: Vec<Track> = tracks.iter().filter(|t| t.auto).cloned().collect();
        assert!(choose_track(&only_auto).unwrap().auto);
        let no_spoken: Vec<Track> = tracks.iter().filter(|t| t.language == "zh-TW").cloned().collect();
        assert_eq!(choose_track(&no_spoken).unwrap().language, "zh-TW");
        assert!(choose_track(&[]).is_none());
    }

    #[test]
    fn reasons_a_video_cannot_be_used() {
        assert_eq!(unusable_reason(&player("OK", "")), None);
        assert!(unusable_reason(&player("LOGIN_REQUIRED", "This video is private")).unwrap().contains("私人"));
        assert!(unusable_reason(&player("LOGIN_REQUIRED", "Sign in to confirm your age")).unwrap().contains("年齡"));
        assert!(unusable_reason(&player("ERROR", "Video unavailable")).unwrap().contains("不存在"));
        assert!(unusable_reason(&player("UNPLAYABLE", "Join this channel to get access to members-only content")).unwrap().contains("會員"));
        let mut live = player("OK", "");
        live["videoDetails"]["isLive"] = Value::Bool(true);
        assert!(unusable_reason(&live).unwrap().contains("直播"));
    }

    #[test]
    fn captions_are_read_in_both_formats() {
        let srv1 = r#"<?xml version="1.0"?><transcript><text start="0.5" dur="2">Hello &amp;amp; welcome</text><text start="62.25" dur="1">it&#39;s &lt;fine&gt;</text><text start="70" dur="1"></text></transcript>"#;
        assert_eq!(
            parse_captions(srv1),
            vec![
                Line { start_ms: 500, text: "Hello & welcome".into() },
                Line { start_ms: 62250, text: "it's <fine>".into() }
            ]
        );
        let srv3 = r#"<timedtext format="3"><body><p t="1000" d="900"><s>你好</s><s>世界</s></p><p t="5000" d="1"/><p t="6000" d="1">第二句</p></body></timedtext>"#;
        assert_eq!(
            parse_captions(srv3),
            vec![Line { start_ms: 1000, text: "你好世界".into() }, Line { start_ms: 6000, text: "第二句".into() }]
        );
    }

    #[test]
    fn the_transcript_keeps_every_line_under_timestamps_and_chapters() {
        let lines: Vec<Line> = (0..10)
            .map(|i| Line { start_ms: i * 20_000, text: format!("Line {i}.") })
            .collect();
        let chapters = vec![
            Chapter { start_ms: 0, title: "Intro".into() },
            Chapter { start_ms: 100_000, title: "Main".into() },
        ];
        let md = transcript_markdown("dQw4w9WgXcQ", &lines, &chapters);
        for i in 0..10 {
            assert!(md.contains(&format!("Line {i}.")), "{i}");
        }
        assert!(md.starts_with("### [0:00](https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=0s) Intro\n\n[0:00](https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=0s) Line 0. Line 1. Line 2. Line 3."));
        assert!(md.contains("### [1:40](https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=100s) Main\n\n[1:40]("));
        assert_eq!(clock(3_723_000), "1:02:03");
    }

    #[test]
    fn notes_made_from_a_video_are_found_and_new_ones_never_replace_them() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("notes");
        std::fs::create_dir_all(root.join("來源")).unwrap();
        std::fs::write(root.join("來源").join("演講.md"), "---\n類型: 影片\n出處: https://www.youtube.com/watch?v=dQw4w9WgXcQ\n---\n").unwrap();
        std::fs::write(root.join("提到.md"), "# x\n\n出處: https://www.youtube.com/watch?v=dQw4w9WgXcQ\n").unwrap();
        let roots = vec![root.to_string_lossy().to_string()];
        let found = notes_for("dQw4w9WgXcQ", &roots);
        assert_eq!(found.len(), 1);
        assert!(found[0].ends_with("演講.md"));
        assert!(notes_for("aaaaaaaaaaa", &roots).is_empty());
        assert_eq!(free_note_path(&root.join("來源"), "演講"), root.join("來源").join("演講 (2).md"));
        assert_eq!(free_note_path(&root.join("來源"), "新的"), root.join("來源").join("新的.md"));
    }

    #[test]
    fn file_names_are_made_safe() {
        assert_eq!(file_name("What is a CPU? | Part 1/3"), "What is a CPU Part 1 3");
        assert_eq!(file_name("..."), "YouTube 影片");
        assert_eq!(file_name(&"字".repeat(100)).chars().count(), 80);
    }

    #[test]
    fn the_note_has_properties_headings_and_the_transcript() {
        let video = Video {
            id: "dQw4w9WgXcQ".into(),
            url: watch_url("dQw4w9WgXcQ"),
            title: "演講: 主題".into(),
            channel: "頻道".into(),
            length_seconds: 2400,
            problem: None,
            track: Some(Track { language: "en".into(), name: "English".into(), auto: true, url: String::new() }),
            tracks: vec![],
            chapters: vec![],
            lines: vec![Line { start_ms: 0, text: "hello".into() }],
        };
        let note = note_text(&video, "2026-12-16");
        assert!(note.starts_with("---\n類型: 影片\n出處: https://www.youtube.com/watch?v=dQw4w9WgXcQ\n標題: \"演講: 主題\"\n頻道: 頻道\n長度: 40:00\n字幕語言: en\n字幕種類: 自動\n取得日期: 2026-12-16\n---\n"));
        let order = ["## 摘要", "## 重點", "## 影片提到的資源", "## 逐字稿", "hello"];
        let at: Vec<usize> = order.iter().map(|h| note.find(h).unwrap()).collect();
        assert!(at.windows(2).all(|w| w[0] < w[1]));
        assert!(note.contains("字幕為自動字幕"));
    }
}
