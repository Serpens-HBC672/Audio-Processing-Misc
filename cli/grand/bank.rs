//! Fetch the full CC BY sample set only on explicit request. No source files are executed.
use anyhow::{ensure, Context, Result};
use std::{env, fs, path::{Path,PathBuf}, process::Command};

const REV: &str = "3382bf9496bba2486f5ab0de55a264d1dfc38404";
const URL: &str = "https://github.com/sfzinstruments/SalamanderGrandPiano.git";

fn git(root:&Path, args:&[&str]) -> Result<String> {
    let result = Command::new("git").current_dir(root)
        .env("GIT_TERMINAL_PROMPT","0").args(args).output().context("Run Git for Salamander")?;
    ensure!(result.status.success(), "Git {:?}: {}",args,String::from_utf8_lossy(&result.stderr));
    Ok(String::from_utf8_lossy(&result.stdout).trim().to_owned())
}

pub(super) fn location() -> PathBuf {
    env::var_os("PIANO_SALAMANDER").map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("models/runtimes/salamander-v3"))
}

pub(super) fn verify(dir:&Path) -> Result<()> {
    ensure!(dir.join(".git").is_dir(), "Run piano install-samples first: {}",dir.display());
    ensure!(git(dir,&["rev-parse","HEAD"])? == REV,"Wrong Salamander revision");
    ensure!(git(dir,&["status","--porcelain","--untracked-files=no","--","Samples"])?.is_empty(),
        "Modified Salamander samples in {}",dir.display());
    Ok(())
}

pub(crate) fn install() -> Result<()> {
    let dir=location();
    if !dir.exists() {
        let parent=dir.parent().context("Invalid bank path")?;
        fs::create_dir_all(parent)?;
        let tmp=tempfile::tempdir_in(parent)?;
        git(tmp.path(),&["init","-q"])?;
        eprintln!("Downloading Salamander Grand Piano v3 (~750 MB, CC BY 3.0)");
        git(tmp.path(),&["fetch","--depth=1","--no-tags",URL,REV])?;
        git(tmp.path(),&["checkout","--detach","-q",REV])?;
        verify(tmp.path())?;
        fs::rename(tmp.path(),&dir)?;
    }
    verify(&dir)?;
    println!("{} • Alexander Holm, SFZ remap by kinwie • CC BY 3.0",dir.display());
    Ok(())
}

// Upper inclusive MIDI velocity per layer from the pinned Data/notes.txt.
pub(super) fn layer(v:u8)->usize {
    [26,34,36,43,46,50,56,64,72,80,88,96,104,112,120,127].partition_point(|&top|top<v)+1
}
pub(super) fn name(root:u8)->String {
    let letter=match root%12 { 0=>"C",3=>"D#",6=>"F#",_=>"A" };
    format!("{letter}{}",root/12-1)
}

// Decode once per distinct file, then mix all its events before loading the next.
pub(super) fn decode(dir:&Path, file:&str) -> Result<Vec<f32>> {
    let source=dir.join("Samples").join(format!("{file}.flac"));
    let data=Command::new("ffmpeg").args(["-nostdin","-v","error","-i"]).arg(&source)
        .args(["-t","90","-ac","2","-ar","44100","-f","f32le","-"]).output()?;
    ensure!(data.status.success() && data.stdout.len()>16 && data.stdout.len()%8==0,
        "Invalid sample {}: {}",source.display(),String::from_utf8_lossy(&data.stderr));
    let mut pcm:Vec<f32>=data.stdout.chunks_exact(4).map(|b|f32::from_le_bytes(b.try_into().unwrap())).collect();
    if file.contains('v') {
        let peak=pcm.iter().take(44100).fold(0f32,|p,x|p.max(x.abs()));
        let onset=pcm.chunks_exact(2).take(4410)
            .position(|s|s[0].abs().max(s[1].abs())>peak*0.01).unwrap_or(0);
        pcm.drain(..onset.saturating_sub(44)*2);
    }
    Ok(pcm)
}

#[test]
fn full_range() {
    assert_eq!((layer(1),layer(127)),(1,16));
    assert_eq!(name(21),"A0");
    assert_eq!(name(108),"C8");
    for i in 1..=16 { assert!((1..=127).any(|v|layer(v)==i)); }
}
