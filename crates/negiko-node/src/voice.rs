//! Local-only audio I/O. No shell interpolation, global recorder or persistent input clips.
use crate::{NodeHandle, Op, channels::endpoint, config::enriched_path, settings_store::save};
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use negiko_protocol::{
    SttDriver, TtsDriver, VoiceConfig, VoiceDoctorReport, resolve_api_key_for_model,
};
use reqwest::{RequestBuilder, Url};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
    time::{Duration, Instant},
};
use tokio::{process::Command, time::timeout};
use uuid::Uuid;

const MAX_CLIP: usize = 16 << 20;
const MAX_WAV: usize = 32 << 20;

fn executable(file: &Path) -> bool {
    let Ok(meta) = file.metadata() else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o111 == 0 {
            return false;
        }
    }
    meta.is_file()
}
fn locate(name: &str) -> Option<PathBuf> {
    let path = Path::new(name);
    if path.is_absolute() {
        return executable(path).then(|| path.into());
    }
    if path.components().count() != 1 {
        return None;
    }
    std::env::split_paths(&enriched_path())
        .filter(|p| p.is_absolute())
        .map(|dir| {
            let path = dir.join(name);
            if cfg!(windows) && path.extension().is_none() {
                path.with_extension("exe")
            } else {
                path
            }
        })
        .find(|p| executable(p))
}
fn first(names: &[&'static str]) -> Option<(&'static str, PathBuf)> {
    names
        .iter()
        .find_map(|name| locate(name).map(|p| (*name, p)))
}
fn whisper(config: &VoiceConfig) -> Option<PathBuf> {
    match config
        .local_whisper_bin
        .as_deref()
        .filter(|s| !s.is_empty())
    {
        Some(name) => locate(name),
        None => first(&["whisper-cli", "whisper"]).map(|(_, p)| p),
    }
}
fn system() -> Option<(&'static str, PathBuf)> {
    match std::env::consts::OS {
        "macos" => locate("/usr/bin/say").map(|p| ("say", p)),
        "linux" => first(&["espeak-ng", "spd-say"]),
        "windows" => first(&["powershell"]),
        _ => None,
    }
}
fn recorder() -> Option<(&'static str, PathBuf)> {
    first(&["rec", "sox", "ffmpeg"])
}
async fn run(cmd: &mut Command, secs: u64) -> Result<String> {
    cmd.kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .env("PATH", enriched_path());
    let mut child = cmd.stdout(Stdio::piped()).spawn()?;
    let stdout = child.stdout.take().context("missing audio helper output")?;
    let (status, output) = timeout(Duration::from_secs(secs), async {
        tokio::join!(child.wait(), crate::local_ops::capture(stdout))
    })
    .await
    .context("audio helper timed out")?;
    ensure!(
        status?.success(),
        "audio helper failed; check model, voice and device permissions"
    );
    Ok(output.trim().to_owned())
}
async fn doctor(config: &VoiceConfig) -> VoiceDoctorReport {
    let binary = whisper(config);
    let recorder = recorder();
    let engine = system();
    let mut voices = Vec::new();
    if let Some((name, path)) = &engine {
        let mut cmd = Command::new(path);
        match *name {
            "say" => {
                let list = run(cmd.args(["-v", "?"]), 5).await.unwrap_or_default();
                for line in list.lines() {
                    if let Some((prefix, _)) = line.split_once('#')
                        && let Some((voice, _)) = prefix.trim().rsplit_once(char::is_whitespace)
                    {
                        voices.push(voice.trim().to_owned());
                    }
                }
                if voices.is_empty() {
                    voices = vec!["Tingting".into(), "Samantha".into(), "Alex".into()];
                }
                voices.sort_by_key(|v| v != &config.tts_voice);
            }
            "espeak-ng" => {
                let list = run(cmd.arg("--voices"), 5).await.unwrap_or_default();
                voices = list
                    .lines()
                    .skip(1)
                    .filter_map(|line| line.split_whitespace().nth(1).map(str::to_owned))
                    .collect();
            }
            "powershell" => {
                let script = r#"
                    [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
                    Add-Type -AssemblyName System.Speech
                    $s=New-Object System.Speech.Synthesis.SpeechSynthesizer
                    $s.GetInstalledVoices() | ForEach-Object {$_.VoiceInfo.Name}
                "#;
                let list = run(
                    cmd.args(["-NoProfile", "-NonInteractive", "-Command", script]),
                    5,
                )
                .await
                .unwrap_or_default();
                voices = list.lines().map(str::to_owned).collect();
            }
            _ => (),
        }
    }
    voices.truncate(16);
    VoiceDoctorReport {
        local_whisper_available: binary.is_some(),
        local_whisper_path: binary.map(|p| p.display().to_string()),
        system_tts_available: engine.is_some(),
        system_tts_engine: engine.map_or("", |(name, _)| name).into(),
        system_voices: voices,
        recorder_available: recorder.is_some(),
        recorder_engine: recorder.map(|(name, _)| name.into()),
    }
}
fn clip_type(mime: &str) -> Result<(&'static str, &'static str)> {
    Ok(match mime.split(';').next().unwrap_or_default().trim() {
        "audio/wav" | "audio/wave" | "audio/x-wav" => ("wav", "audio/wav"),
        "audio/mp3" | "audio/mpeg" => ("mp3", "audio/mpeg"),
        "audio/m4a" | "audio/x-m4a" | "audio/mp4" => ("m4a", "audio/mp4"),
        "audio/webm" => ("webm", "audio/webm"),
        "audio/ogg" => ("ogg", "audio/ogg"),
        "audio/flac" => ("flac", "audio/flac"),
        "audio/aac" => ("aac", "audio/aac"),
        _ => bail!("unsupported audio MIME type"),
    })
}
fn limited(path: &Path, max: usize) -> Result<Vec<u8>> {
    let mut data = Vec::new();
    fs::File::open(path)?
        .take(max as u64 + 1)
        .read_to_end(&mut data)?;
    ensure!(
        !data.is_empty() && data.len() <= max,
        "empty or oversized audio helper output"
    );
    Ok(data)
}
// DirectShow needs a real device name, not the literal string "default".
async fn microphone(bin: &Path) -> Result<String> {
    let mut cmd = Command::new(bin);
    cmd.kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .args([
            "-hide_banner",
            "-list_devices",
            "true",
            "-f",
            "dshow",
            "-i",
            "dummy",
        ]);
    // Device listing deliberately exits nonzero; ffmpeg prints it on stderr.
    let out = timeout(Duration::from_secs(5), cmd.output())
        .await
        .context("microphone discovery timed out")??;
    let devices = String::from_utf8_lossy(&out.stderr);
    let name = devices
        .lines()
        .filter(|s| s.contains("(audio)"))
        .find_map(|s| s.split('"').nth(1))
        .context("no DirectShow microphone found; check microphone permissions")?;
    Ok(format!("audio={name}"))
}
async fn record(duration: u32) -> Result<Vec<u8>> {
    ensure!(
        (1..=30).contains(&duration),
        "recording duration must be 1–30 seconds"
    );
    let (name, path) =
        recorder().context("install SoX (rec) or ffmpeg and grant microphone permission")?;
    let dir = tempfile::tempdir()?;
    let output = dir.path().join("clip.wav");
    let mut cmd = Command::new(&path);
    let secs = duration.to_string();
    if name == "ffmpeg" {
        let (format, device) = match std::env::consts::OS {
            "macos" => ("avfoundation", String::from(":0")),
            "windows" => ("dshow", microphone(&path).await?),
            _ => ("pulse", String::from("default")),
        };
        cmd.args([
            "-nostdin",
            "-f",
            format,
            "-i",
            &device,
            "-t",
            &secs,
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
        ])
        .arg(&output);
    } else {
        if name == "sox" {
            cmd.arg("-d");
        }
        cmd.args(["-c", "1", "-r", "16000", "-b", "16"])
            .arg(&output)
            .args(["trim", "0", &secs]);
    }
    run(&mut cmd, duration as u64 + 10).await?;
    limited(&output, MAX_CLIP)
}
async fn local_whisper(
    config: &VoiceConfig,
    bytes: &[u8],
    ext: &str,
    language: &str,
) -> Result<String> {
    let bin = whisper(config)
        .context("install whisper-cli or whisper, or configure local_whisper_bin")?;
    let dir = tempfile::tempdir()?;
    let path = dir.path().join(format!("clip.{ext}"));
    fs::write(&path, bytes)?;
    let mut cmd = Command::new(&bin);
    cmd.current_dir(dir.path());
    let model = config
        .local_whisper_model_path
        .as_deref()
        .filter(|v| !v.is_empty());
    if bin.file_stem().is_some_and(|name| name == "whisper") {
        cmd.arg(&path)
            .args(["--output_format", "txt", "--verbose", "False"]);
        if language != "auto" {
            cmd.args(["--language", language]);
        }
        if let Some(model) = model {
            cmd.args(["--model", model]);
        }
    } else {
        if let Some(model) = model {
            cmd.args(["-m", model]);
        }
        cmd.args(["-l", language, "-nt", "-np", "-f"]).arg(&path);
    }
    let stdout = run(&mut cmd, 60).await?;
    let transcript = dir.path().join("clip.txt");
    if transcript.is_file() {
        return Ok(String::from_utf8(limited(&transcript, 1 << 20)?)?);
    }
    Ok(stdout
        .lines()
        .map(|line| {
            line.split_once("] ")
                .filter(|(stamp, _)| stamp.starts_with('[') && stamp.contains("-->"))
                .map_or(line, |(_, text)| text)
                .trim()
        })
        .collect::<Vec<_>>()
        .join("\n"))
}
fn multipart(
    req: RequestBuilder,
    model: &str,
    language: &str,
    mime: &str,
    ext: &str,
    bytes: &[u8],
) -> Result<RequestBuilder> {
    let boundary = format!("negiko-{}", Uuid::new_v4());
    let mut body = Vec::with_capacity(bytes.len() + 512);
    for (key, value) in [("model", model), ("language", language)] {
        if key == "language" && value == "auto" {
            continue;
        }
        write!(
            body,
            "--{boundary}\r\nContent-Disposition: form-data; name=\"{key}\"\r\n\r\n{value}\r\n"
        )?;
    }
    write!(
        body,
        "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"clip.{ext}\"\r\nContent-Type: {mime}\r\n\r\n"
    )?;
    body.extend_from_slice(bytes);
    write!(body, "\r\n--{boundary}--\r\n")?;
    Ok(req
        .header(
            "Content-Type",
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(body))
}
async fn response(req: RequestBuilder, max: usize) -> Result<Vec<u8>> {
    let mut res = req
        .timeout(Duration::from_secs(60))
        .send()
        .await
        .context("voice provider request failed")?;
    ensure!(
        res.status().is_success(),
        "voice provider HTTP {}",
        res.status().as_u16()
    );
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.context("voice response interrupted")? {
        ensure!(bytes.len() + chunk.len() <= max, "voice response too large");
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}
async fn native(text: &str, voice: &str, rate: f32) -> Result<Vec<u8>> {
    let (name, bin) = system().context("install a system speech engine (espeak-ng on Linux)")?;
    let dir = tempfile::tempdir()?;
    let wav = dir.path().join("speech.wav");
    let wpm = (rate * 180.).round().to_string();
    let mut cmd = Command::new(bin);
    match name {
        "say" => {
            if !voice.is_empty() {
                cmd.args(["-v", voice]);
            }
            cmd.args(["-r", &wpm, "-o"])
                .arg(&wav)
                .args(["--data-format=LEI16@22050", "--", text]);
        }
        "espeak-ng" => {
            if !voice.is_empty() && voice != "Tingting" {
                cmd.args(["-v", voice]);
            }
            cmd.args(["-s", &wpm, "-w"]).arg(&wav).args(["--", text]);
        }
        "powershell" => {
            let script = r#"
                $ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Speech
                $s=New-Object System.Speech.Synthesis.SpeechSynthesizer
                try {
                    if ($env:NEGIKO_VOICE -and $env:NEGIKO_VOICE -ne 'Tingting') {$s.SelectVoice($env:NEGIKO_VOICE)}
                    $s.Rate=[int]$env:NEGIKO_RATE; $s.SetOutputToWaveFile($env:NEGIKO_WAV); $s.Speak($env:NEGIKO_TEXT)
                } finally {$s.Dispose()}
            "#;
            cmd.env("NEGIKO_WAV", &wav)
                .env("NEGIKO_TEXT", text)
                .env("NEGIKO_VOICE", voice)
                .env(
                    "NEGIKO_RATE",
                    ((rate.log2() * 5.).round() as i32).to_string(),
                )
                .args(["-NoProfile", "-NonInteractive", "-Command", script]);
        }
        _ => bail!("spd-say cannot export WAV; install espeak-ng"),
    }
    run(&mut cmd, 60).await?;
    limited(&wav, MAX_WAV)
}
// RIFF chunks are word aligned. macOS say includes metadata before the sample data.
fn duration(wav: &[u8]) -> Result<u64> {
    ensure!(
        wav.starts_with(b"RIFF") && wav.get(8..12) == Some(b"WAVE"),
        "expected WAV audio"
    );
    let mut rest = &wav[12..];
    let mut rate = 0;
    while rest.len() >= 8 {
        let size = u32::from_le_bytes(rest[4..8].try_into()?) as usize;
        let data = &rest[8..];
        if &rest[..4] == b"data" {
            let len = if size == u32::MAX as usize {
                data.len()
            } else {
                size
            };
            ensure!(
                rate > 0 && len > 0 && len <= data.len(),
                "invalid WAV samples"
            );
            return Ok((len as u64 * 1000 / rate).max(1));
        }
        if &rest[..4] == b"fmt " && size >= 16 && size <= data.len() {
            rate = u32::from_le_bytes(data[8..12].try_into()?) as u64;
        }
        rest = data
            .get(size.saturating_add(size % 2)..)
            .context("truncated WAV")?;
    }
    bail!("missing WAV samples")
}
fn cache(dir: &Path, bytes: &[u8]) -> Result<String> {
    let dir = dir.join("tts_cache");
    ensure!(!dir.is_symlink(), "invalid speech cache directory");
    fs::create_dir_all(&dir)?;
    let key = format!("{:x}", Sha256::digest(bytes));
    let file = dir.join(format!("tts-{}.wav", &key[..24]));
    crate::settings_store::atomic_write(&file, bytes)?;
    let mut entries = Vec::new();
    for entry in fs::read_dir(&dir)? {
        let entry = entry?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if entry.path() != file
            && entry.file_type()?.is_file()
            && name.starts_with("tts-")
            && name.ends_with(".wav")
        {
            entries.push((entry.metadata()?.modified()?, entry.path()));
        }
    }
    entries.sort();
    for (_, path) in entries.iter().take(entries.len().saturating_sub(23)) {
        fs::remove_file(path)?;
    }
    Ok(Url::from_file_path(std::path::absolute(file)?)
        .map_err(|_| anyhow::anyhow!("invalid cache URL"))?
        .into())
}
fn check_rate(rate: f32) -> Result<()> {
    ensure!((0.25..=4.).contains(&rate), "voice rate must be 0.25–4");
    Ok(())
}
impl NodeHandle {
    fn audio_api(&self, id: Option<&str>, model: &str, path: &str) -> Result<RequestBuilder> {
        let provider = self.active_provider(id)?;
        let base = endpoint(&provider.base_url)?;
        ensure!(base.query().is_none(), "invalid voice provider URL");
        let mut req = self.0.http.post(format!(
            "{}/audio/{path}",
            base.as_str().trim_end_matches('/')
        ));
        let key = resolve_api_key_for_model(
            provider.api_key.as_deref().unwrap_or_default(),
            &provider.key_routes,
            model,
        );
        if !key.is_empty() {
            req = req.bearer_auth(key);
        }
        for (name, value) in provider.extra_headers {
            ensure!(
                !matches!(
                    name.to_ascii_lowercase().as_str(),
                    "authorization"
                        | "host"
                        | "content-length"
                        | "transfer-encoding"
                        | "content-type"
                        | "connection"
                ),
                "reserved voice provider header"
            );
            req = req.header(name, value);
        }
        Ok(req)
    }
    pub(super) async fn voice_request(&self, op: Op) -> Result<Op> {
        let started = Instant::now();
        let config = {
            let mut current = self.0.voice.lock().unwrap();
            if let Op::VoiceConfigSet { config } = &op {
                check_rate(config.tts_rate)?;
                save(&self.0.intel.dir.join("voice_config.json"), config)?;
                *current = config.clone();
            }
            current.clone()
        };
        match op {
            Op::VoiceConfigSet { .. } | Op::VoiceConfigGet => Ok(Op::VoiceState {
                doctor: doctor(&config).await,
                config,
            }),
            Op::VoiceTranscribe { .. } | Op::VoiceRecordClip { .. } => {
                ensure!(config.stt_enabled, "speech recognition is disabled");
                let (bytes, mime, language) = match op {
                    Op::VoiceTranscribe {
                        audio_base64,
                        mime_type,
                        language,
                    } => {
                        ensure!(
                            audio_base64.len() <= MAX_CLIP.div_ceil(3) * 4,
                            "audio exceeds 16 MiB"
                        );
                        (STANDARD.decode(audio_base64)?, mime_type, language)
                    }
                    Op::VoiceRecordClip { duration_secs } => {
                        (record(duration_secs).await?, "audio/wav".into(), None)
                    }
                    _ => unreachable!(),
                };
                ensure!(
                    !bytes.is_empty() && bytes.len() <= MAX_CLIP,
                    "expected 1 byte to 16 MiB of audio"
                );
                let (ext, mime) = clip_type(&mime)?;
                let language = language.as_deref().unwrap_or(&config.stt_language);
                ensure!(
                    !language.is_empty()
                        && language.len() <= 32
                        && language
                            .bytes()
                            .all(|c| c.is_ascii_alphabetic() || c == b'-'),
                    "invalid language"
                );
                let (driver, text) = match config.stt_driver {
                    SttDriver::LocalWhisper => (
                        "local_whisper",
                        local_whisper(&config, &bytes, ext, language).await?,
                    ),
                    SttDriver::OpenaiCompatible => {
                        let req = self.audio_api(
                            config.stt_provider_id.as_deref(),
                            &config.stt_model,
                            "transcriptions",
                        )?;
                        let req = multipart(req, &config.stt_model, language, mime, ext, &bytes)?;
                        let body: Value = serde_json::from_slice(&response(req, 1 << 20).await?)?;
                        (
                            "openai_compatible",
                            body["text"]
                                .as_str()
                                .context("missing transcript")?
                                .to_owned(),
                        )
                    }
                };
                Ok(Op::VoiceTranscribed {
                    text: text.trim().into(),
                    duration_ms: started.elapsed().as_millis() as u64,
                    driver: driver.into(),
                })
            }
            Op::VoiceSynthesize { text, voice, rate } => {
                ensure!(config.tts_enabled, "speech synthesis is disabled");
                ensure!(
                    !text.trim().is_empty() && text.chars().count() <= 8000 && !text.contains('\0'),
                    "expected 1–8000 characters"
                );
                let rate = rate.unwrap_or(config.tts_rate);
                check_rate(rate)?;
                let voice = voice.unwrap_or(config.tts_voice);
                let wav = match config.tts_driver {
                    TtsDriver::SystemNative => native(&text, &voice, rate).await?,
                    TtsDriver::OpenaiCompatible => {
                        let req = self.audio_api(
                            config.tts_provider_id.as_deref(),
                            &config.tts_model,
                            "speech",
                        )?;
                        response(req.json(&json!({"model":config.tts_model,"input":text,"voice":voice,"speed":rate,"response_format":"wav"})),MAX_WAV).await?
                    }
                };
                let duration_ms = duration(&wav)?;
                let node = self.clone();
                tokio::task::spawn_blocking(move || {
                    let file_url = {
                        let _lock = node.0.voice_cache.lock().unwrap();
                        cache(&node.0.intel.dir, &wav)?
                    };
                    Ok(Op::VoiceSynthesized {
                        file_url,
                        audio_base64: STANDARD.encode(wav),
                        mime_type: "audio/wav".into(),
                        duration_ms,
                    })
                })
                .await?
            }
            _ => bail!("invalid voice operation"),
        }
    }
}
