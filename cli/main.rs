//! Repository-local command. Engines run as separate processes and exchange files.
mod arrangement;
mod vocal;
mod black;
mod download;
mod engines;
mod engraving;
mod media;
mod pdf;
mod reduce;
mod roll;
mod samples;
mod grand;
use anyhow::{ensure, Context, Result};
use clap::{Parser, Subcommand, ValueEnum};
use serde::Deserialize;
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Instant,
};

#[derive(Parser)]
#[command(
    version,
    about = "Local audio/video → piano. PDF and engine commands can run standalone."
)]
struct Cli {
    #[command(subcommand)]
    command: Action,
    /// Interpreter for optional models and Verovio. Can be a venv path.
    #[arg(long, global = true, default_value = "python")]
    python: String,
}
#[derive(Subcommand)]
enum Action {
    /// Replay Audio-Fidelity from a local run folder without loading models.
    VocalConsensus { folder: PathBuf },
    /// Download or verify the full 16-layer Salamander v3 FLAC bank.
    InstallSamples,
    /// Render a dense piano MIDI directly, with track colors and no particles.
    BlackMidi(black::Options),
    /// Manage the portable MuseScore Studio cache.
    Engines {
        #[command(subcommand)]
        command: engines::Engines,
    },
    /// Check local Studio availability and fonts without downloading.
    Doctor,
    /// Engrave existing MusicXML directly, without running any models.
    Pdf(pdf::Print),
    /// Choose and run a model combination by input, goal and device.
    #[command(disable_help_flag = true)]
    Choose {
        #[arg(num_args = 0.., trailing_var_arg = true, allow_hyphen_values = true)]
        args: Vec<std::ffi::OsString>,
    },
    /// Check local dependencies or actually infer on a short local recording.
    Models {
        #[arg(long)]
        probe: Option<PathBuf>,
        /// Restrict inference to one or more engines (comma-separated).
        #[arg(long, requires = "probe", value_delimiter = ',')]
        only: Vec<String>,
    },
    /// Convert a local media file, MIDI or note JSON into a new directory.
    Convert(Box<Job>),
}
#[derive(clap::Args)]
struct Job {
    #[command(flatten)]
    audio: grand::Options,
    input: PathBuf,
    #[arg(short, long)]
    out: PathBuf,
    #[arg(long, value_enum, default_value = "basic-pitch")]
    model: Model,
    /// Apply the two-hand reduction after transcription (or on MIDI/JSON import).
    #[arg(long, conflicts_with_all=["raw","playability"])]
    playable: bool,
    #[arg(long, conflicts_with="playability")]
    raw: bool,
    #[arg(long, value_parser=clap::builder::PossibleValuesParser::new([
        clap::builder::PossibleValue::new("complete").alias("studio"),
        clap::builder::PossibleValue::new("playable"),
        clap::builder::PossibleValue::new("raw"),
    ]))]
    playability: Option<String>,
    #[arg(long, value_parser=["enhance","report","off"])]
    melody_mode: Option<String>,
    #[command(flatten)]
    cover: arrangement::Cover,
    /// Run GAME and ROSVOT on the existing Tsumugi vocal stem before reduction.
    #[arg(long, conflicts_with = "vocal_guide")]
    protect_vocals: bool,
    /// Replay a lead-guide.json on the corresponding piano arrangement.
    #[arg(long)]
    vocal_guide: Option<PathBuf>,
    /// Replay independent voice and instrument evidence on the same source MIDI.
    #[arg(long, conflicts_with_all=["protect_vocals","vocal_guide"])]
    fidelity_guide: Option<PathBuf>,
    #[arg(long, value_delimiter = ',', value_enum, default_value = "xml,wav,mp4")]
    export: Vec<Format>,
    /// First N seconds of audio/video. MIDI and JSON must already fit in 10 minutes.
    #[arg(long,default_value_t=600,value_parser=clap::value_parser!(u32).range(1..=600))]
    seconds: u32,
    #[arg(long,default_value="720",value_parser=["540","720","1080"])]
    height: String,
    #[arg(long,default_value="30",value_parser=["24","30","60"])]
    fps: String,
    #[arg(long,default_value="libx264", value_parser=["libx264","h264_nvenc","h264_qsv","h264_amf"])]
    encoder: String,
    /// Native YUV renderer or the original RGBA / Skia animation.
    #[arg(long,default_value="native", value_parser=["native","canvas"])]
    renderer: String,
    /// Disable key glows and sparks while preserving key highlights.
    #[arg(long)]
    no_effects: bool,
    #[arg(long, default_value = "")]
    title: String,
    #[arg(long, default_value = "")]
    artist: String,
    #[arg(long,default_value="auto",value_parser=["auto","cpu","cuda"])]
    device: String,
    #[arg(long,default_value="kernel",value_parser=["kernel","perf2score"])]
    score: String,
    /// Engraving engine for PDF output.
    #[arg(long, value_parser = ["musescore", "verovio"])]
    pdf_engine: Option<String>,
}
#[derive(Clone, Copy, Debug, ValueEnum, PartialEq)]
enum Model {
    BasicPitch,
    Transkun,
    Game,
    Rosvot,
    Vocalparse,
    DemucsVocals,
    DemucsPiano,
    Pop2piano,
    Tsumugi,
    TsumugiCover,
    TsumugiVocal,
    Etude,
    Yourmt3,
    MrMt3,
}
#[derive(Clone, ValueEnum, PartialEq)]
enum Format {
    Midi,
    Xml,
    Pdf,
    Wav,
    Mp4,
}

#[derive(Deserialize)]
struct Note {
    midi: u8,
    start: f64,
    dur: f64,
    vel: f32,
    #[serde(default)]
    channel: u8,
    #[serde(rename="releaseVelocity")]
    release_velocity: Option<u8>,
    #[serde(default, rename="track")]
    _track: usize,
    hand: Option<String>,
}
impl Note {
    // Colour the two registers when a single MIDI track has no hand information.
    fn display_hand(&self) -> &str {
        self.hand.as_deref().unwrap_or(if self.midi < 60 { "left" } else { "right" })
    }
}
#[derive(Deserialize)]
struct Pedal {
    start: f64,
    end: f64,
}
#[derive(Deserialize)]
struct Song {
    notes: Vec<Note>,
    #[serde(default)]
    sustain: Vec<Pedal>,
    #[serde(default)]
    controls: Vec<grand::Control>,
}

fn run(c: &mut Command) -> Result<()> {
    let now = Instant::now();
    let code = c
        .stdout(Stdio::inherit())
        .status()
        .with_context(|| format!("Cannot launch {:?}", c.get_program()))?;
    ensure!(code.success(), "{:?} exited with {code}", c.get_program());
    eprintln!(
        "  {:?} {:.2}s",
        c.get_program(),
        now.elapsed().as_secs_f64()
    );
    Ok(())
}
fn main() -> Result<()> {
    let cli = Cli::parse();
    if matches!(
        &cli.command,
        Action::Convert(_) | Action::Choose { .. } | Action::Models { .. }
    ) {
        ensure!(
            Path::new("tools/transcribe.mjs").exists(),
            "Run from the repository root"
        );
    }
    match cli.command {
        Action::VocalConsensus { folder } => vocal::run(&folder),
        Action::InstallSamples => grand::bank::install(),
        Action::BlackMidi(options) => black::render(options),
        Action::Engines { command } => engines::manage(command),
        Action::Doctor => engines::doctor(),
        Action::Pdf(print) => print.export(&cli.python),
        Action::Choose { args } => run(Command::new(&cli.python)
            .arg("tools/choose.py")
            .args(args)
            .env("PIANO_CLI", std::env::current_exe()?)),
        Action::Models { probe, only } => {
            let mut c = Command::new(&cli.python);
            c.args(["tools/models.py", "list"]);
            if let Some(input) = probe {
                c.arg(input.canonicalize()?)
                    .arg(std::env::current_exe()?)
                    .args(only);
            }
            run(&mut c)
        }
        Action::Convert(job) => job.convert(&cli.python),
    }
}
impl Job {
    fn has(&self, f: Format) -> bool {
        self.export.contains(&f)
    }
    fn performance(&self) -> &str {
        if self.playable { "playable" } else if self.raw { "raw" }
        else { match self.playability.as_deref() { Some("playable") => "playable", Some("raw") => "raw", _ => "complete" } }
    }
    fn review(&self) -> bool {
        (self.protect_vocals || self.vocal_guide.is_some() || self.fidelity_guide.is_some()) && self.melody_mode.as_deref() != Some("off")
    }
    fn convert(&self, python: &str) -> Result<()> {
        let start = Instant::now();
        if self.has(Format::Wav) || self.has(Format::Mp4) { self.audio.check()?; }
        let cover = matches!(self.model, Model::TsumugiCover | Model::TsumugiVocal);
        ensure!(cover || self.cover == arrangement::Cover::default(), "Cover options need a Cover V2 model");
        ensure!(self.melody_mode.is_none() || self.protect_vocals || self.vocal_guide.is_some() || self.fidelity_guide.is_some(),
                "Melody mode requires --protect-vocals or --vocal-guide");
        ensure!(self.performance() != "raw" || self.melody_mode.as_deref() != Some("enhance"),
                "Raw mode cannot enhance velocities");
        let dual = self.cover.style.as_deref() == Some("fidelity");
        let uses_dual = dual || self.cover.compare_styles.iter().any(|s| s == "fidelity");
        ensure!(!uses_dual || (self.protect_vocals && self.review()), "Fidelity requires --protect-vocals");
        ensure!(self.cover.lyrics_config.is_none() || (dual && self.model == Model::TsumugiVocal),
                "Lyrics review requires the vocal fidelity pipeline");
        ensure!(self.cover.verify_with.is_empty() || uses_dual, "--verify-with requires fidelity");
        ensure!(self.device != "cuda" || !self.cover.verify_with.iter().any(|s| s == "transkun"),
                "Transkun requires a CPU environment");
        let input = self.input.canonicalize().context("Input file missing")?;
        ensure!(input.is_file(), "Expected a local file");
        let suffix = input
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_lowercase();
        let symbolic = matches!(suffix.as_str(), "mid" | "midi" | "json");
        ensure!(
            !symbolic || self.model == Model::BasicPitch,
            "--model requires audio/video input"
        );
        ensure!(
            !symbolic || input.metadata()?.len() <= 32 * 1024 * 1024,
            "MIDI/JSON exceeds 32 MiB"
        );
        ensure!(
            self.title.chars().count() <= 100 && self.artist.chars().count() <= 80,
            "Credit too long"
        );
        ensure!(
            self.score == "kernel" || self.has(Format::Xml) || self.has(Format::Pdf),
            "Choose --export xml or pdf for --score"
        );
        ensure!(
            !self.protect_vocals || (!symbolic && self.model == Model::TsumugiVocal),
            "--protect-vocals requires --model tsumugi-vocal"
        );
        ensure!(
            (self.vocal_guide.is_none() && self.fidelity_guide.is_none()) || symbolic,
            "Guide replay requires the corresponding MIDI or note JSON"
        );
        if self.device == "cuda" && !symbolic {
            ensure!(
                !matches!(self.model, Model::BasicPitch | Model::Transkun),
                "CPU-only transcription path"
            );
        }
        if self.has(Format::Mp4) {
            // Both renderers use Canvas for the keyboard and background.
            run(Command::new("node").args(["-e", "require('@napi-rs/canvas').createCanvas(1, 1)"]))
                .context("MP4 needs Canvas. Run npm ci --ignore-scripts in the repository root")?;
        }
        fs::create_dir(&self.out).context("Choose a NEW directory under an existing parent")?;
        let out = self.out.canonicalize()?;
        let prefix = out.join("source");
        let mut decode_seconds = 0.;
        let source = if symbolic {
            input
        } else {
            let model = self.model.to_possible_value().unwrap();
            let name = model.get_name();
            eprintln!("Analyzing first {} s with {name}", self.seconds);
            if matches!(
                self.model,
                Model::BasicPitch | Model::Transkun | Model::DemucsPiano | Model::DemucsVocals
            ) {
                let mode = match self.model {
                    Model::BasicPitch => "direct",
                    Model::Transkun => "transkun-piano",
                    _ => name,
                };
                let device = if self.device == "auto" {
                    "cpu"
                } else {
                    &self.device
                };
                run(Command::new("node")
                    .arg("tools/transcribe.mjs")
                    .arg(input)
                    .arg(&prefix)
                    .args([
                        "--mode",
                        mode,
                        "--max-seconds",
                        &self.seconds.to_string(),
                        "--python",
                        python,
                        "--device",
                        device,
                    ]))?;
                prefix.with_extension("json")
            } else {
                let timer = Instant::now();
                media::decode(&input, &out.join("input.wav"), self.seconds)?;
                decode_seconds = timer.elapsed().as_secs_f64();
                let mut worker = Command::new(python);
                worker.args(["tools/models.py", name]).arg(&out).arg(&self.device);
                if cover {
                    worker.env("PIANO_CLI", std::env::current_exe()?);
                    worker.arg(self.cover.request(self.review())?);
                }
                run(&mut worker)?;
                prefix.with_extension("mid")
            }
        };
        let guide = if !self.review() {
            None
        } else if self.protect_vocals {
            Some(out.join("lead-guide.json"))
        } else {
            self.vocal_guide.clone().or_else(|| self.fidelity_guide.clone())
        };
        let render = Instant::now();
        if self.cover.compare_styles.is_empty() {
            let evidence = out.join("fidelity-guide.json");
            self.finish(python, &source, &out, if dual { Some(&evidence) } else { guide.as_deref() },
                        dual || self.fidelity_guide.is_some())?;
        } else {
            for style in &self.cover.compare_styles {
                let take = out.join(style);
                if self.score == "perf2score" {
                    fs::create_dir(take.join("cover"))?;
                    for name in ["cover/input.sheetsage.json", "multitrack.mid"] {
                        fs::copy(out.join(name), take.join(name))?;
                    }
                }
                let evidence = out.join("fidelity-guide.json");
                self.finish(python, &take.join("source.mid"), &take,
                            if style == "fidelity" { Some(&evidence) } else { guide.as_deref() },
                            style == "fidelity")?;
            }
        }
        if cover {
            let path = out.join("run.json");
            let mut report: serde_json::Value = serde_json::from_slice(&fs::read(&path)?)?;
            report["seconds"]["decode"] = decode_seconds.into();
            report["seconds"]["export"] = render.elapsed().as_secs_f64().into();
            report["seconds"]["total"] = start.elapsed().as_secs_f64().into();
            report["playability"] = self.performance().into();
            report["review"] = self.review().into();
            fs::write(path, serde_json::to_vec_pretty(&report)?)?;
        }
        Ok(())
    }

    fn finish(&self, python: &str, source: &Path, out: &Path, guide: Option<&Path>, dual: bool) -> Result<()> {
        let xml = out.join("piano.musicxml");
        let playable = self.performance() == "playable";
        let guided = guide.is_some();
        let kernel = self.score == "kernel" && (self.has(Format::Xml) || self.has(Format::Pdf));
        let mut prepare = Command::new("node");
        prepare
            .arg("tools/prepare.mjs")
            .arg(source)
            .arg(&out)
            .arg(if playable || guided { "native" } else { "false" })
            .arg(kernel.to_string())
            .arg(&self.title)
            .arg(&self.artist);
        if playable || guided {
            let report_only = self.performance() == "raw" || self.melody_mode.as_deref() == Some("report");
            reduce::prepare(&mut prepare, guide, out, playable, report_only, dual)?;
        } else {
            run(&mut prepare)?;
        }
        let song: Song = serde_json::from_slice(&fs::read(out.join("piano.json"))?)?;
        if self.score == "perf2score" {
            run(Command::new(python)
                .args(["tools/models.py", "perf2score"])
                .arg(&out)
                .arg(&self.device))?;
        }
        if self.has(Format::Pdf) {
            pdf::Print::converted(
                xml.clone(),
                self.pdf_engine.clone(),
                self.title.clone(),
                self.artist.clone(),
            )
            .export(python)?;
        }
        let movie = self.has(Format::Mp4);
        if movie || self.has(Format::Wav) {
            let fps = self.fps.parse::<u32>()?;
            let first = song
                .notes
                .iter()
                .map(|n| n.start)
                .fold(f64::INFINITY, f64::min);
            let shift = if movie { 1.84 - first } else { 0.0 };
            let end = song
                .notes
                .iter()
                .map(|n| n.start + n.dur)
                .chain(song.sustain.iter().map(|s| s.end))
                .chain(song.controls.iter().filter(|c|matches!(c.controller,64|66)).map(|c|c.time))
                .fold(0., f64::max);
            let frames = ((end + shift + 0.68) * fps as f64).ceil() as u32;
            let wav = out.join("piano.wav");
            let start = Instant::now();
            let length = frames as usize * 44100 / fps as usize;
            self.audio.render(&song,shift,length,&wav)?;
            eprintln!("Sample mix {:.2}s", start.elapsed().as_secs_f64());
            if movie {
                self.movie(out, &song, shift, frames, fps)?;
                if !self.has(Format::Wav) {
                    fs::remove_file(wav)?;
                }
            }
        }
        println!("{} notes → {}", song.notes.len(), out.display());
        Ok(())
    }

    fn movie(&self, out: &Path, song: &Song, shift: f64, frames: u32, fps: u32) -> Result<()> {
        let height = self.height.parse::<u32>()?;
        let size = format!("{}x{height}", height * 16 / 9);
        let style = if self.title.is_empty() && self.artist.is_empty() {
            "none"
        } else {
            "banner"
        };
        let card = serde_json::json!({"style":style,"title":self.title,"artist":self.artist});
        let native = self.renderer == "native";
        let start = Instant::now();
        eprintln!("Rendering with {}", self.renderer);
        let mut ff = Command::new("ffmpeg");
        ff.args([
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-n",
            "-f",
            "rawvideo",
            "-pixel_format",
            if native { "yuv420p" } else { "rgba" },
            "-video_size",
            &size,
            "-framerate",
            &self.fps,
            "-i",
            "pipe:0",
            "-i",
        ])
        .arg(out.join("piano.wav"))
        .args(["-c:v", &self.encoder]);
        if self.encoder == "libx264" {
            ff.args(["-preset", "veryfast", "-crf", "18"]);
        }
        ff.args(["-pix_fmt","yuv420p","-c:a","aac","-b:a","160k","-movflags","+faststart","-metadata",
            self.audio.comment()])
            .arg(out.join("encoding.mp4"));
        if native {
            let stage = roll::Roll::load(height, &card)?;
            let mut encoder = ff
                .stdin(Stdio::piped())
                .spawn()
                .context("Could not start FFmpeg")?;
            let result = stage.write(
                song,
                shift,
                frames,
                fps,
                !self.no_effects,
                encoder.stdin.take().unwrap(),
            );
            if result.is_err() {
                let _ = encoder.kill();
            }
            let status = encoder.wait()?;
            result.context("Failed writing video to FFmpeg")?;
            ensure!(status.success(), "FFmpeg exited with {status}");
        } else {
            let events: Vec<_> = song
                .notes
                .iter()
                .map(|n| {
                    (
                        n.start + shift,
                        n.start + shift + n.dur,
                        n.midi,
                        n.vel,
                        n.display_hand(),
                    )
                })
                .collect();
            let job = serde_json::json!({"frames":frames,"fps":fps,"height":height,"events":events,"effects":!self.no_effects,"labels":false,"card":card});
            let mut writer = Command::new("node")
                .arg("desktop/roll-frames.cjs")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()?;
            ff.stdin(writer.stdout.take().unwrap());
            // Move the pipe into FFmpeg. Don't retain a reader on early encoder exit.
            let result = (|| -> Result<()> {
                serde_json::to_writer(writer.stdin.take().unwrap(), &job)?;
                run(&mut ff)
            })();
            drop(ff);
            if result.is_err() {
                let _ = writer.kill();
            }
            let status = writer.wait()?;
            result?;
            ensure!(status.success(), "Frame renderer failed: {status}");
        }
        fs::rename(out.join("encoding.mp4"), out.join("piano.mp4"))?;
        eprintln!(
            "{frames} frames ({:.1} fps)",
            frames as f64 / start.elapsed().as_secs_f64()
        );
        Ok(())
    }
}
