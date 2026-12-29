//! Standalone MusicXML printing. The optional Verovio route still uses the repository.
use crate::{engines, engraving, run};
use anyhow::{ensure, Context, Result};
use std::{
    env, fs,
    io::{Read, Seek, SeekFrom},
    path::PathBuf,
    process::Command,
};

#[derive(clap::Args)]
pub struct Print {
    /// Existing uncompressed UTF-8 MusicXML.
    input: PathBuf,
    /// New PDF. The default is next to the input.
    #[arg(short, long)]
    out: Option<PathBuf>,
    #[arg(long,value_parser=["musescore","verovio"])]
    engine: Option<String>,
    /// Prefer the pinned version over a system installation.
    #[arg(long)]
    install: bool,
    /// Never download Studio.
    #[arg(long)]
    offline: bool,
    /// Absolute path of a Studio executable.
    #[arg(long)]
    musescore: Option<PathBuf>,
    /// Custom .mss print style.
    #[arg(long)]
    style: Option<PathBuf>,
    /// Preserve all original chord, voice and octave notation.
    #[arg(long)]
    literal: bool,
    #[arg(long, default_value = "")]
    title: String,
    #[arg(long, default_value = "")]
    artist: String,
}

impl Print {
    pub fn converted(
        input: PathBuf,
        engine: Option<String>,
        title: String,
        artist: String,
    ) -> Self {
        Self {
            input,
            engine,
            title,
            artist,
            out: None,
            install: false,
            offline: false,
            musescore: None,
            style: None,
            literal: false,
        }
    }
    pub fn export(self, python: &str) -> Result<()> {
        let engine = self
            .engine
            .or_else(|| env::var("PIANO_PDF_ENGINE").ok())
            .unwrap_or_else(|| "musescore".into());
        let output = self.out.unwrap_or_else(|| self.input.with_extension("pdf"));
        if engine == "verovio" {
            ensure!(
                !self.install && self.musescore.is_none() && self.style.is_none(),
                "Studio options cannot be used with Verovio"
            );
            let mut cmd =
                Command::new(env::var_os("PIANO_PDF_PYTHON").unwrap_or_else(|| python.into()));
            cmd.arg("tools/score_pdf.py")
                .arg(self.input)
                .arg("-o")
                .arg(output)
                .args(["--engine", "verovio"])
                .arg(format!("--title={}", self.title))
                .arg(format!("--artist={}", self.artist));
            if self.literal {
                cmd.arg("--literal");
            }
            return run(&mut cmd);
        }
        ensure!(engine == "musescore", "Unknown PDF engine");
        ensure!(
            output
                .extension()
                .is_some_and(|s| s.eq_ignore_ascii_case("pdf"))
                && !output.try_exists()?
                && !output.is_symlink(),
            "Choose a new .pdf destination: {}",
            output.display()
        );
        let file = fs::File::open(&self.input).context("Cannot open MusicXML")?;
        ensure!(file.metadata()?.is_file(), "Expected a regular file");
        let mut data = Vec::new();
        file.take(32 * 1024 * 1024 + 1).read_to_end(&mut data)?;
        ensure!(data.len() <= 32 * 1024 * 1024, "MusicXML exceeds 32 MiB");
        let prepared = engraving::prepare(&data, &self.title, &self.artist, self.literal)?;
        let dest = env::current_dir()?.join(&output);
        let tmp = tempfile::tempdir_in(dest.parent().context("Missing output folder")?)?;
        let source = tmp.path().join("print.musicxml");
        let pdf = tmp.path().join("print.pdf");
        fs::write(&source, prepared)?;
        let style = if let Some(p) = self.style {
            ensure!(p.is_file(), "Style file missing");
            env::current_dir()?.join(p)
        } else {
            let p = tmp.path().join("piano.mss");
            fs::write(&p, include_bytes!("../tools/piano.mss"))?;
            p
        };
        let bin = engines::resolve(self.musescore, self.install, self.offline)?;
        engines::render(&bin, &source, &pdf, &style)?;
        let mut check = fs::File::open(&pdf).context("Studio produced no PDF")?;
        let len = check.metadata()?.len();
        let mut magic = [0; 5];
        check.read_exact(&mut magic)?;
        let mut tail = Vec::new();
        check.seek(SeekFrom::Start(len.saturating_sub(1024)))?;
        check.read_to_end(&mut tail)?;
        ensure!(
            len >= 100 && &magic == b"%PDF-" && tail.windows(5).any(|s| s == b"%%EOF"),
            "Invalid or truncated PDF"
        );
        drop(check);
        fs::hard_link(&pdf,&dest).context("Cannot publish PDF without overwriting. Choose a new path on a filesystem with hard links.")?;
        println!("{}", output.display());
        Ok(())
    }
}
