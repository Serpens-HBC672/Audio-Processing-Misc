//! Local media boundary for external-model inference, matching tools/local-media.mjs.
use anyhow::{bail, ensure, Context, Result};
use std::{
    fs,
    io::{self, Read},
    path::Path,
    process::{Child, Command, ExitStatus, Stdio},
    thread,
    time::{Duration, Instant},
};

const FORMATS: &str = "aac,flac,matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,mp3,ogg,wav";

fn supported(path: &Path) -> bool {
    path.extension()
        .and_then(|s| s.to_str())
        .is_some_and(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "mp3"
                    | "wav"
                    | "m4a"
                    | "aac"
                    | "flac"
                    | "ogg"
                    | "opus"
                    | "mp4"
                    | "mov"
                    | "webm"
                    | "mkv"
            )
        })
}

fn wait(child: &mut Child, timeout: Duration) -> Result<ExitStatus> {
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) if started.elapsed() < timeout => thread::sleep(Duration::from_millis(10)),
            result => {
                let _ = child.kill();
                let _ = child.wait();
                result.context("Cannot wait for FFmpeg")?;
                bail!("FFmpeg timed out after {} seconds", timeout.as_secs());
            }
        }
    }
}

pub fn decode(input: &Path, output: &Path, seconds: u32) -> Result<()> {
    ensure!(
        (1..=600).contains(&seconds),
        "Invalid audio extraction range"
    );
    let input = input.canonicalize().context("Media file not found")?;
    ensure!(
        input.is_file() && supported(&input),
        "Unsupported local media file"
    );
    // Use an absolute path so filenames cannot be parsed as FFmpeg options or URLs.
    let output = std::env::current_dir()?.join(output);
    ensure!(
        output
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("wav"))
            && matches!(fs::symlink_metadata(&output), Err(e) if e.kind() == io::ErrorKind::NotFound),
        "Audio extraction needs a new WAV output path"
    );

    let mut child = Command::new("ffmpeg")
        .args([
            "-nostdin",
            "-hide_banner",
            "-v",
            "error",
            "-n",
            "-protocol_whitelist",
            "file,pipe",
            "-format_whitelist",
            FORMATS,
            "-ss",
            "0.000000",
            "-i",
        ])
        .arg(input)
        .arg("-t")
        .arg(seconds.to_string())
        .args([
            "-map",
            "0:a:0",
            "-vn",
            "-sn",
            "-dn",
            "-ac",
            "2",
            "-ar",
            "44100",
            "-c:a",
            "pcm_s16le",
            "-f",
            "wav",
        ])
        .arg(&output)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .context("FFmpeg is required for command-line media decoding")?;

    // Drain diagnostics even for damaged media. A full pipe must not block FFmpeg,
    // and error output must not accumulate in memory for the length of the song.
    let mut errors = child.stderr.take().unwrap();
    let diagnostics = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = errors.by_ref().take(2048).read_to_end(&mut buf);
        let _ = io::copy(&mut errors, &mut io::sink());
        String::from_utf8_lossy(&buf)
            .trim()
            .chars()
            .take(500)
            .collect::<String>()
    });
    let status = wait(&mut child, Duration::from_secs(180));
    let detail = diagnostics.join().unwrap_or_default();
    if !status?.success() {
        if detail.contains("matches no streams") || detail.contains("does not contain any stream") {
            bail!("This file has no audio track to transcribe");
        }
        bail!("Could not decode the media audio: {detail}");
    }
    // A valid WAV header may be present even if FFmpeg decoded zero frames.
    let wav = hound::WavReader::open(output).context("Invalid decoded WAV")?;
    ensure!(
        wav.duration() > 0,
        "No audio samples in the selected time range"
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_supported_media_extensions() {
        for name in [
            "a.MP3", "a.wav", "a.M4A", "a.aac", "a.flac", "a.ogg", "a.opus", "a.mp4", "a.MOV",
            "a.webm", "a.mkv",
        ] {
            assert!(supported(Path::new(name)));
        }
        for name in ["a.m3u8", "a.mp4.txt", "a.mid", "wav"] {
            assert!(!supported(Path::new(name)));
        }
    }

    #[test]
    fn rejects_invalid_durations_before_launching_decoder() {
        for seconds in [0, 601] {
            let err =
                decode(Path::new("missing.wav"), Path::new("unused.wav"), seconds).unwrap_err();
            assert!(err.to_string().contains("range"));
        }
    }

    #[test]
    fn local_decode_is_bounded_stereo_and_never_overwrites() {
        if Command::new("ffmpeg").arg("-version").output().is_err() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("piano-decode-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let source = dir.join("source.WAV");
        let target = dir.join("model input.wav");
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: 22050,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut writer = hound::WavWriter::create(&source, spec).unwrap();
        for _ in 0..44100 {
            writer.write_sample(100_i16).unwrap();
        }
        writer.finalize().unwrap();
        decode(&source, &target, 1).unwrap();
        let reader = hound::WavReader::open(&target).unwrap();
        assert_eq!(
            reader.spec(),
            hound::WavSpec {
                channels: 2,
                sample_rate: 44100,
                ..spec
            }
        );
        assert_eq!(reader.duration(), 44100);
        drop(reader);
        let bytes = fs::read(&target).unwrap();
        assert!(decode(&source, &target, 2).is_err());
        assert_eq!(fs::read(&target).unwrap(), bytes);
        assert!(decode(&source, &dir.join("unsupported.mp3"), 1).is_err());
        let fake = dir.join("playlist.wav");
        fs::write(
            &fake,
            b"#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nmissing.ts\n",
        )
        .unwrap();
        assert!(decode(&fake, &dir.join("invalid.wav"), 1).is_err());
        let empty = dir.join("empty.wav");
        hound::WavWriter::create(&empty, spec)
            .unwrap()
            .finalize()
            .unwrap();
        assert!(decode(&empty, &dir.join("empty-out.wav"), 1).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
