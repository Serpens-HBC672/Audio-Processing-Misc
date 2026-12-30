//! Bake the text and digit atlas once. No per-frame font work or MIDI text in filter expressions.
use super::{rect, Frame, Options, W};
use anyhow::{ensure, Result};
use std::{fs, path::Path, process::Command};

pub(super) const HEIGHT: usize = 84;
const CELL: usize = 22;
const ROW: usize = 38;
const BACK: u32 = 0x090f1c;

pub(super) struct Header {
    pixels: Vec<[u8; 4]>,
}

pub(super) fn grouped(n: usize) -> String {
    let digits = n.to_string();
    let mut out = String::new();
    for (i, ch) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 { out.push(','); }
        out.push(ch);
    }
    out
}

impl Header {
    pub fn new(options: &Options, dir: &Path, total: usize) -> Result<Self> {
        let mut filters = Vec::new();
        let mut label = |text: &str, x: usize, y: usize, size: usize, color: &str, bold: bool| -> Result<()> {
            let file = format!("text{}.txt", filters.len());
            fs::write(dir.join(&file), text.replace(['\r','\n'], " "))?;
            let font = if bold { "DejaVu Sans Bold" } else { "DejaVu Sans" };
            filters.push(format!("drawtext=font='{font}':textfile={file}:expansion=none:fontsize={size}:fontcolor=0x{color}:x={x}:y={y}"));
            Ok(())
        };
        label(&options.title(), 40, 12, 31, "f5f8ff", true)?;
        let credit = match &options.artist {
            Some(a) => format!("{a}    /    BLACK MIDI    /    {} KEYS", options.keys),
            None => format!("BLACK MIDI    /    {} KEYS", options.keys),
        };
        label(&credit, 42, 52, 18, "a7b8d1", false)?;
        label("NOTES", 1212, 14, 15, "70dfda", true)?;
        label(&format!("/  {}", grouped(total)), 1450, 46, 22, "a7b8d1", false)?;
        label("NPS", 1694, 14, 15, "efc387", true)?;
        let mut filter = format!("color=c=0x{BACK:06x}:s=1920x{},format=bgr0,{}", HEIGHT + ROW, filters.join(","));
        for (i,c) in "0123456789,".chars().enumerate() {
            filter.push_str(&format!(",drawtext=font='DejaVu Sans Mono':text='{c}':fontsize=30:fontcolor=white:x={}:y={}-ascent",
                i*CELL+1, HEIGHT+30));
        }
        let out = Command::new("ffmpeg").current_dir(dir)
            .args(["-v","error","-f","lavfi","-i",&filter,"-frames:v","1","-pix_fmt","bgr0","-f","rawvideo","-"])
            .output()?;
        ensure!(out.status.success() && out.stdout.len()==W*(HEIGHT+ROW)*4,
            "Header needs FFmpeg drawtext and fonts (or use --no-header): {}", String::from_utf8_lossy(&out.stderr));
        let mut pixels: Vec<[u8;4]> = out.stdout.chunks_exact(4).map(|v| v.try_into().unwrap()).collect();
        rect(&mut pixels, 19, 13, 4, 56, 0x70dfda);
        Ok(Self { pixels })
    }

    fn digits(&self, frame: &mut Frame, x: usize, n: usize) {
        let text = grouped(n);
        let cell = CELL.min((W - x - 6) / text.len());
        for (i,b) in text.bytes().enumerate() {
            let col = if b == b',' { 10 } else { (b-b'0') as usize };
            for y in 0..ROW {
                let src = (HEIGHT+y)*W + col*CELL;
                let dest = (y+38)*W + x + i*cell;
                frame[dest..dest+cell].copy_from_slice(&self.pixels[src..src+cell]);
            }
        }
    }

    pub fn draw(&self, frame: &mut Frame, played: usize, nps: usize, progress: usize) {
        frame[..W*HEIGHT].copy_from_slice(&self.pixels[..W*HEIGHT]);
        self.digits(frame, 1211, played);
        self.digits(frame, 1693, nps);
        rect(frame,0,HEIGHT-3, W,3,0x26344e);
        rect(frame,0,HEIGHT-3,progress,3,0x70dfda);
    }
}
