//! Optional offline SFZ rendering and constant-gain loudness matching.
use anyhow::{ensure, Context, Result};
use std::{env,fs,path::Path,process::Command};

pub(super) fn external(sfz:&Path, wav:&Path, shift:f64, frames:usize) -> Result<()> {
    let temp=tempfile::tempdir()?;
    let raw=temp.path().join("sfizz.wav");
    let binary=env::var_os("PIANO_SFIZZ_RENDER").unwrap_or_else(||"sfizz_render".into());
    let status=Command::new(binary).arg("--sfz").arg(sfz.canonicalize()?)
        .arg("--midi").arg(wav.with_extension("mid"))
        .arg("--wav").arg(&raw).args(["--samplerate","44100","--polyphony","256"])
        .status().context("Install sfizz_render or set PIANO_SFIZZ_RENDER")?;
    ensure!(status.success() && raw.is_file(),"sfizz_render failed: {status}");
    let offset=(shift*44100.).round() as i64;
    let timing=if offset>=0 {format!("adelay={offset}S:all=1")}
        else {format!("atrim=start_sample={},asetpts=PTS-STARTPTS",-offset)};
    let filter=format!("aresample=44100,{timing},apad,atrim=end_sample={frames}");
    let status=Command::new("ffmpeg").args(["-nostdin","-v","error","-n","-i"]).arg(raw)
        .arg("-af").arg(filter).args(["-ac","2","-c:a","pcm_s24le"]).arg(wav).status()?;
    ensure!(status.success(),"SFZ timeline alignment failed");
    Ok(())
}

// Use loudnorm for measurement only. Never compress to force the requested loudness.
pub(super) fn match_level(wav:&Path,target:i32) -> Result<()> {
    let probe=Command::new("ffmpeg").args(["-nostdin","-nostats","-i"]).arg(wav)
        .args(["-af","loudnorm=print_format=json","-f","null","-"]).output()?;
    ensure!(probe.status.success(),"FFmpeg loudness measurement failed");
    let log=String::from_utf8_lossy(&probe.stderr);
    let start=log.rfind('{').context("Missing loudness measurement")?;
    let end=log.rfind('}').context("Truncated loudness measurement")?;
    ensure!(end>start,"Invalid loudness measurement");
    let report:serde_json::Value=serde_json::from_str(&log[start..=end])?;
    let value=|key:&str| -> Result<f64> {
        let n=report[key].as_str().context("Missing FFmpeg measurement")?.parse::<f64>()?;
        ensure!(n.is_finite(),"Audio too short or silent for loudness matching");
        Ok(n)
    };
    let (lu,tp)=(value("input_i")?,value("input_tp")?);
    let gain=(target as f64-lu).min(-1.8-tp);
    eprintln!("Input {lu:.2} LUFS, {tp:.2} dBTP. Gain {gain:.2} dB, expected {:.2} LUFS",lu+gain);
    let dir=tempfile::tempdir_in(wav.parent().context("Missing WAV parent")?)?;
    let adjusted=dir.path().join("adjusted.wav");
    let status=Command::new("ffmpeg").args(["-nostdin","-v","error","-n","-i"]).arg(wav)
        .arg("-af").arg(format!("volume={gain}dB")).args(["-c:a","pcm_s24le"]).arg(&adjusted).status()?;
    ensure!(status.success(),"Loudness adjustment failed");
    fs::rename(adjusted,wav)?;
    Ok(())
}
