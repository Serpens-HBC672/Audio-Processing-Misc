//! Decode each required Salamander sample once. Mix in blocks independent of song length.
use super::Song;
use anyhow::{ensure, Context, Result};
use std::{collections::BTreeMap, fs::File, path::Path};
use symphonia::core::{audio::SampleBuffer, errors::Error, io::MediaSourceStream, probe::Hint};

const RATE: usize = 44100;
const BLOCK: usize = 4096;
pub(crate) struct Sample {
    pub(crate) rate: u32,
    pub(crate) pcm: Vec<f32>,
}
impl Sample {
    pub(crate) fn load(key: u8) -> Result<Self> {
        let name = match key % 12 {
            0 => "C",
            3 => "Ds",
            6 => "Fs",
            _ => "A",
        };
        let filename = format!("samples/salamander/{name}{}.mp3", key / 12 - 1);
        let stream = MediaSourceStream::new(
            Box::new(File::open(&filename).context(filename)?),
            Default::default(),
        );
        let opts = symphonia::core::formats::FormatOptions {
            enable_gapless: true,
            ..Default::default()
        };
        let mut reader = symphonia::default::get_probe()
            .format(
                Hint::new().with_extension("mp3"),
                stream,
                &opts,
                &Default::default(),
            )?
            .format;
        let params = &reader
            .default_track()
            .context("No sample track")?
            .codec_params;
        let mut decoder = symphonia::default::get_codecs().make(params, &Default::default())?;
        let mut pcm = Vec::new();
        let rate = params.sample_rate.context("Missing sample rate")?;
        loop {
            let packet = match reader.next_packet() {
                Ok(p) => p,
                Err(Error::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
                Err(e) => return Err(e.into()),
            };
            let decoded = decoder.decode(&packet)?;
            ensure!(
                decoded.spec().channels.count() == 2 && decoded.spec().rate == rate,
                "Invalid piano sample"
            );
            let mut buf = SampleBuffer::<f32>::new(decoded.capacity() as u64, *decoded.spec());
            buf.copy_interleaved_ref(decoded);
            pcm.extend_from_slice(buf.samples());
        }
        ensure!(pcm.len() > 4, "Empty sample");
        Ok(Self { rate, pcm })
    }
}
struct Voice {
    key: u8,
    start: usize,
    release: usize,
    end: usize,
    step: f64,
    gain: f32,
}
fn frame(t: f64) -> usize {
    (t * RATE as f64).round() as usize
}

pub(super) fn mix(song: &Song, shift: f64, length: usize, path: &Path) -> Result<()> {
    let mut samples = BTreeMap::new();
    let mut voices = Vec::new();
    let mut next = [f64::INFINITY; 128];
    for note in song.notes.iter().rev() {
        let key = ((note.midi + 1) / 3) * 3;
        if let std::collections::btree_map::Entry::Vacant(slot) = samples.entry(key) {
            slot.insert(Sample::load(key)?);
        }
        let sample = &samples[&key];
        let step =
            2_f64.powf((note.midi as f64 - key as f64) / 12.) * sample.rate as f64 / RATE as f64;
        let start = frame(note.start + shift);
        let up = note.start + note.dur;
        let index = song.sustain.partition_point(|p| p.start <= up);
        let held = if index > 0 {
            up.max(song.sustain[index - 1].end)
        } else {
            up
        };
        let following = &mut next[note.midi as usize];
        let release = frame(held.min(*following) + shift);
        *following = note.start;
        let end = (release + frame(0.35))
            .min(start + ((sample.pcm.len() / 2 - 1) as f64 / step) as usize);
        voices.push(Voice {
            key,
            start,
            release,
            end,
            step,
            gain: note.vel * 0.9,
        });
    }
    voices.reverse();
    let mut output = hound::WavWriter::create(
        path,
        hound::WavSpec {
            channels: 2,
            sample_rate: RATE as u32,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        },
    )?;
    let mut pending = voices.iter().peekable();
    let mut active = Vec::new();
    for offset in (0..length).step_by(BLOCK) {
        let stop = length.min(offset + BLOCK);
        let mut block = [0f32; BLOCK * 2];
        while pending.peek().is_some_and(|v| v.start < stop) {
            active.push(pending.next().unwrap());
        }
        for v in &active {
            let pcm = &samples[&v.key].pcm;
            for i in v.start.max(offset)..stop.min(v.end) {
                let x = (i - v.start) as f64 * v.step;
                let k = x as usize * 2;
                let frac = x.fract() as f32;
                let tail = (v.end - i) as f32 / (v.end - v.release.min(v.end)).max(1) as f32;
                let gain = v.gain * tail.min(1.).powi(2) * ((v.end - i) as f32 / 64.).min(1.);
                for ch in 0..2 {
                    block[(i - offset) * 2 + ch] +=
                        gain * (pcm[k + ch] * (1. - frac) + pcm[k + 2 + ch] * frac);
                }
            }
        }
        active.retain(|v| v.end > stop);
        for &s in &block[..(stop - offset) * 2] {
            output.write_sample((s.tanh() * 32767.) as i16)?;
        }
    }
    output.finalize()?;
    Ok(())
}
