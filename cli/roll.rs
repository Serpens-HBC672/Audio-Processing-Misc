//! Native piano roll. A single static Skia frame supplies typography and key geometry.
//! Animated elements are painted directly into limited-range I420 for the encoder.
use crate::Song;
use anyhow::{ensure, Context, Result};
use serde::Deserialize;
use std::{
    io::Write,
    process::{Command, Stdio},
};

#[derive(Deserialize)]
struct Key {
    center: f64,
    width: f64,
    dark: bool,
    height: f64,
    colors: [u32; 4],
}
#[derive(Deserialize)]
struct Stage {
    #[serde(rename = "W")]
    width: f64,
    #[serde(rename = "H")]
    height: f64,
    rail: f64,
    lead: f64,
    geometry: Vec<Key>,
}

// BT.601 (limited range), the same conversion used by swscale for the RGBA input.
#[inline]
fn yuv(r: i32, g: i32, b: i32) -> [u8; 3] {
    [
        (16 + ((66 * r + 129 * g + 25 * b + 128) >> 8)) as u8,
        (128 + ((-38 * r - 74 * g + 112 * b + 128) >> 8)) as u8,
        (128 + ((112 * r - 94 * g - 18 * b + 128) >> 8)) as u8,
    ]
}
fn color(rgb: u32) -> [u8; 3] {
    yuv(
        ((rgb >> 16) & 255) as i32,
        ((rgb >> 8) & 255) as i32,
        (rgb & 255) as i32,
    )
}

fn background(w: usize, h: usize, rgba: &[u8]) -> Vec<u8> {
    let area = w * h;
    let mut out = vec![0; area * 3 / 2];
    for row in (0..h).step_by(2) {
        for x in (0..w).step_by(2) {
            let pos = row * w + x;
            let mut u = 2;
            let mut v = 2;
            for i in [pos, pos + 1, pos + w, pos + w + 1] {
                let pixel = &rgba[4 * i..4 * i + 3];
                let [l, a, b] = yuv(pixel[0].into(), pixel[1].into(), pixel[2].into());
                out[i] = l;
                u += a as u16;
                v += b as u16;
            }
            let j = area + (row / 2) * (w / 2) + x / 2;
            out[j] = (u / 4) as u8;
            out[j + area / 4] = (v / 4) as u8;
        }
    }
    out
}
pub struct Roll {
    stage: Stage,
    w: usize,
    h: usize,
    base: Vec<u8>,
    banner: bool,
}
struct Event {
    pitch: usize,
    start: f64,
    end: f64,
    velocity: f32,
    tint: [u8; 3],
    index: usize,
}

impl Roll {
    pub fn load(height: u32, card: &serde_json::Value) -> Result<Self> {
        let mut child = Command::new("node")
            .arg("tools/roll-stage.cjs")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .context("Cannot launch stage renderer")?;
        let request = serde_json::json!({"height":height,"card":card});
        let sent = serde_json::to_writer(child.stdin.take().unwrap(), &request);
        let output = child.wait_with_output()?;
        sent?;
        ensure!(output.status.success(), "Static piano stage failed");
        let split = output
            .stdout
            .iter()
            .position(|b| *b == b'\n')
            .context("Missing stage geometry")?;
        let stage: Stage = serde_json::from_slice(&output.stdout[..split])?;
        let rgba = &output.stdout[split + 1..];
        let h = height as usize;
        let w = h * 16 / 9;
        ensure!(
            stage.geometry.len() == 88
                && stage.width == 1280.0
                && stage.height == 720.0
                && rgba.len() == w * h * 4,
            "Invalid stage dimensions"
        );
        Ok(Self {
            stage,
            w,
            h,
            base: background(w, h, rgba),
            banner: card["style"] == "banner",
        })
    }

    pub fn write(
        &self,
        song: &Song,
        shift: f64,
        frames: u32,
        fps: u32,
        effects: bool,
        mut sink: impl Write,
    ) -> Result<()> {
        let mut frame = self.base.clone();
        let mut notes = song.notes.iter().enumerate().peekable();
        let mut visible = Vec::<Event>::new();
        let n = self.w * self.h;
        for i in 0..frames {
            let now = i as f64 / fps as f64;
            let progress = i as f64 / (frames - 1).max(1) as f64;
            visible.retain(|e| e.end > now || (effects && e.start + 0.65 > now));
            while notes
                .peek()
                .is_some_and(|(_, note)| note.start + shift <= now + self.stage.lead)
            {
                let (index, note) = notes.next().unwrap();
                let pitch = usize::from(note.midi - 21);
                let side = match note.hand.as_deref() {
                    None => 0,
                    Some("left") => 1,
                    Some("right") => 2,
                    _ => 3,
                };
                visible.push(Event {
                    pitch,
                    index,
                    start: note.start + shift,
                    end: note.start + shift + note.dur,
                    velocity: note.vel,
                    tint: self.stage.geometry[pitch].colors.map(color)[side],
                });
            }
            frame.copy_from_slice(&self.base);
            for (c, (start, len, scale)) in [(0, n, 1), (n, n / 4, 2), (n + n / 4, n / 4, 2)]
                .into_iter()
                .enumerate()
            {
                let mut p = Plane {
                    pixels: &mut frame[start..start + len],
                    w: self.w / scale,
                    h: self.h / scale,
                    c,
                };
                p.draw(&self.stage, &visible, now, progress, self.banner, effects);
            }
            sink.write_all(&frame)?;
        }
        Ok(())
    }
}

struct Plane<'a> {
    pixels: &'a mut [u8],
    w: usize,
    h: usize,
    c: usize,
}
#[inline]
fn mix(a: u8, b: u8, alpha: u32) -> u8 {
    ((a as u32 * (256 - alpha) + b as u32 * alpha + 128) >> 8) as u8
}
impl Plane<'_> {
    // Coordinates are clipped in signed space before accessing the frame.
    fn line(&mut self, y: i32, x: i32, r: i32, tint: u8, alpha: u32) {
        if y < 0 || y >= self.h as i32 {
            return;
        }
        let l = x.max(0);
        let r = r.min(self.w as i32);
        if r <= l {
            return;
        }
        let o = y as usize * self.w;
        let dst = &mut self.pixels[o + l as usize..o + r as usize];
        if alpha == 256 {
            dst.fill(tint);
        } else {
            for v in dst {
                *v = mix(*v, tint, alpha);
            }
        }
    }
    fn spot(&mut self, cx: i32, cy: i32, rx: i32, ry: i32, tint: u8, strength: u32) {
        for dy in -ry..=ry {
            let y = cy + dy;
            if y < 0 || y >= self.h as i32 {
                continue;
            }
            let row = y as usize * self.w;
            let a = (ry - dy.abs()) as u32 * strength / ry as u32;
            for x in (cx - rx).max(0)..(cx + rx).min(self.w as i32) {
                let pixel = &mut self.pixels[row + x as usize];
                let weight = a * (rx - (x - cx).abs()) as u32 / rx as u32;
                *pixel = mix(*pixel, tint, weight);
            }
        }
    }
    fn draw(
        &mut self,
        stage: &Stage,
        events: &[Event],
        now: f64,
        progress: f64,
        banner: bool,
        effects: bool,
    ) {
        let scale = self.h as f64 / stage.height;
        let px = |v: f64| (v * scale).round() as i32;
        let rail = px(stage.rail);
        let ceiling = if banner { px(76.) } else { 0 };
        let white = [235, 128, 128][self.c];
        let mut pressed = [None; 88];
        for black in [false, true] {
            for event in events {
                let key = &stage.geometry[event.pitch];
                if key.dark != black || event.end <= now {
                    continue;
                }
                let x = px(key.center);
                let w = px(key.width * 0.45).max(2);
                let tint = event.tint[self.c];
                if event.start <= now {
                    pressed[event.pitch] = Some(tint);
                }
                let pos = |time: f64| px(stage.rail * (1. - (time - now) / stage.lead));
                let y0 = pos(event.end);
                let y1 = pos(event.start).min(rail);
                let radius = px(4.).min(w - 1).max(1);
                let glow = px(4.).max(1);
                let strong = mix(tint, white, (event.velocity * 60.) as u32);
                for y in y0.max(ceiling)..y1 {
                    let edge = (y - y0).min(y1 - y - 1);
                    let inset = (radius - edge).max(0);
                    let half = w - (inset * inset) / (radius * 2);
                    let (a, b) = (x - half, x + half);
                    self.line(y, a - glow, a, tint, 34);
                    self.line(y, b, b + glow, tint, 34);
                    self.line(y, a, b, if edge < 1 { white } else { tint }, 239);
                    if edge >= 1 {
                        self.line(y, a, a + 1, white, 130);
                        self.line(y, b - 1, b, white, 130);
                        self.line(y, a + 1, a + (half * 2 / 3).max(2), strong, 256);
                        self.line(y, a + 1, a + 2, white, 149);
                        if y1 - y == 2 {
                            self.line(y, a + 1, b - 1, white, 205);
                        }
                    }
                }
            }
        }
        // Tint ivory only where visible, leaving the static ebony caps intact.
        for (index, key) in stage.geometry.iter().enumerate() {
            let Some(tint) = pressed[index] else {
                continue;
            };
            let x = px(key.center);
            let left = px(key.center - key.width / 2.) + 1;
            let right = px(key.center + key.width / 2.);
            let mut a = left;
            let mut b = right;
            let mut overlap = 0;
            if !key.dark {
                if let Some(k) = index
                    .checked_sub(1)
                    .map(|i| &stage.geometry[i])
                    .filter(|k| k.dark)
                {
                    a = px(k.center + k.width / 2.) + 1;
                    overlap = px(k.height) + 1;
                }
                if let Some(k) = stage.geometry.get(index + 1).filter(|k| k.dark) {
                    b = px(k.center - k.width / 2.) - 1;
                    overlap = px(k.height) + 1;
                }
            }
            let height = px(key.height) - 2;
            for y in 1..height {
                let (l, r) = if y < overlap { (a, b) } else { (left, right) };
                self.line(y + rail, l, r, tint, 237 - (118 * y / height) as u32);
            }
            self.line(rail + height - 2, left, right, tint, 256);
            if effects {
                self.spot(x, rail - 1, px(55.), px(12.), tint, 165);
                self.spot(x, rail - 2, px(22.), px(55.), white, 140);
                self.line(rail - 1, x - px(10.), x + px(10.), white, 252);
            }
        }
        if effects {
            // Deterministic particles use the attack time, never a frame-to-frame RNG.
            for event in events
                .iter()
                .rev()
                .filter(|e| now >= e.start && now - e.start < 0.65)
                .take(24)
            {
                let t = now - event.start;
                let cx = stage.geometry[event.pitch].center;
                let mut seed = event.index as u32;
                let mut rand = || {
                    seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                    seed as f64 / u32::MAX as f64
                };
                for _ in 0..10 {
                    let x = px(cx + (rand() - 0.5) * (8. + t * 145.));
                    let speed = (110. + rand() * 225.) * (0.65 + event.velocity as f64 * 0.55);
                    let y = rail - px((speed * t - 90. * t * t).max(0.)) - 1;
                    let opacity = ((1. - t / 0.65) * 220.) as u32;
                    let r = px(1.5 + rand() * 2.).max(1);
                    self.spot(x, y, r * 2, r * 2, event.tint[self.c], opacity / 2);
                    self.spot(x, y, r, r, white, opacity);
                }
            }
        }
        if banner {
            for y in px(74.)..ceiling {
                self.line(
                    y,
                    0,
                    (progress * self.w as f64).round() as i32,
                    color(0x70d8cd)[self.c],
                    256,
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn limited_range_and_subsampling() {
        assert_eq!(background(2, 2, &[0; 16]), [16, 16, 16, 16, 128, 128]);
        assert_eq!(background(2, 2, &[255; 16]), [235, 235, 235, 235, 128, 128]);
        let checker = [
            255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255,
        ];
        assert_eq!(background(2, 2, &checker), [82, 144, 41, 235, 128, 128]);
    }
    #[test]
    fn clipping_cannot_wrap_into_adjacent_rows() {
        let mut pixels = [0u8; 16];
        let mut plane = Plane {
            pixels: &mut pixels,
            w: 4,
            h: 4,
            c: 0,
        };
        plane.line(1, -2, 2, 200, 256);
        plane.line(2, 3, 8, 100, 256);
        plane.line(-1, 0, 3, 180, 256);
        assert_eq!(
            pixels,
            [0, 0, 0, 0, 200, 200, 0, 0, 0, 0, 0, 100, 0, 0, 0, 0]
        );
    }
}
