//! Piano-only mix. Short, weak strokes have a much shorter release, never a visual cutoff.
use super::midi::Note;
use crate::samples::Sample;
use anyhow::{ensure, Result};
use std::path::Path;

const RATE: usize = 44100;
fn frame(us: u64) -> usize { (us * RATE as u64 / 1_000_000) as usize }

pub(super) fn mix(notes: &[Note], duration: u64, path: &Path) -> Result<()> {
    let mut output = vec![[0f32;2]; frame(duration)];
    let mut pitches = vec![Vec::new();128];
    for n in notes { pitches[n.pitch as usize].push(n); }
    // Resample once per pitch, including the octaves beyond the sample library.
    for (pitch, events) in pitches.into_iter().enumerate() {
        if events.is_empty() { continue; }
        let root = (((pitch+1)/3)*3).clamp(21,108);
        let sample = Sample::load(root as u8)?;
        // Remove only the near-silent prefix; leave the piano attack intact.
        let peak = sample.pcm.iter().fold(0f32,|a,x| a.max(x.abs()));
        let skip = sample.pcm.chunks_exact(2).take(sample.rate as usize/10)
            .position(|pair| pair[0].abs().max(pair[1].abs()) > peak*0.005)
            .unwrap_or(0).saturating_sub(sample.rate as usize/2000);
        let source = &sample.pcm[2*skip..];
        let step = 2f64.powf((pitch as f64-root as f64)/12.) * sample.rate as f64 / RATE as f64;
        let max_hold = events.iter().map(|n| frame(n.end)-frame(n.start)).max().unwrap();
        let len = (((source.len()/2-1) as f64 / step) as usize).min(max_hold+RATE);
        let pcm: Vec<[f32;2]> = (0..len).map(|i| {
            let pos = i as f64 * step;
            let k = pos as usize * 2;
            let frac = pos.fract() as f32;
            std::array::from_fn(|c| source[k+c]*(1.-frac)+source[k+c+2]*frac)
        }).collect();
        for n in events {
            let start = frame(n.start);
            let hold = frame(n.end)-start;
            let v = n.vel as f32/127.;
            let gain = v.powf(2.5);
            let tail = ((0.032 + 0.36*v*v)*RATE as f32) as usize;
            let count = (hold+tail).min(pcm.len()).min(output.len()-start);
            for (i, (dst, src)) in output[start..start+count].iter_mut().zip(&pcm).enumerate() {
                let env = ((count-i) as f32 / tail as f32).min(1.);
                let g = gain*env*env;
                dst[0] += src[0]*g;
                dst[1] += src[1]*g;
            }
        }
    }
    let peak = output.iter().flatten().fold(0f32,|a,x| a.max(x.abs()));
    ensure!(peak.is_finite() && peak > 0., "Invalid or silent mix");
    println!("mix peak before normalization: {peak}");
    let mut wav = hound::WavWriter::create(path, hound::WavSpec {
        channels:2, sample_rate:RATE as u32, bits_per_sample:16, sample_format:hound::SampleFormat::Int
    })?;
    for value in output.iter().flatten() {
        wav.write_sample((value * (29000./peak)) as i16)?;
    }
    wav.finalize()?;
    Ok(())
}
