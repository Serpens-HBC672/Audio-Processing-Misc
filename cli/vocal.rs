//! Audio-Fidelity: make one monophonic reference from raw detector events.
//! ROSVOT already uses RMVPE. F0 is a consistency gate, never a third vote.
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{fs, path::Path};

#[derive(Deserialize)]
struct Pitch {
    f0_hz: Vec<f64>,
    hop_seconds: f64,
}

#[derive(Clone, Copy, Deserialize)]
struct Raw {
    start: f64,
    end: f64,
    pitch: f64,
}

#[derive(Clone, Serialize, Debug)]
struct Note {
    start: f64,
    dur: f64,
    midi: u8,
    source: &'static str,
    agrees: bool,
    f0_fraction: f64,
    conflict: bool,
}

fn read<T: serde::de::DeserializeOwned>(file: &Path) -> Result<T> {
    ensure!(fs::metadata(file)?.len() <= 16 * 1024 * 1024, "Oversize vocal data");
    serde_json::from_slice(&fs::read(file)?).with_context(|| file.display().to_string())
}

fn validate(track: &[Raw]) -> Result<()> {
    let mut last = 0.0;
    ensure!(track.len() <= 60000, "Too many vocal events");
    for n in track {
        ensure!(n.start >= last - 1e-6 && n.start >= 0. && n.start < n.end
            && n.end <= 601. && (0.0..=128.).contains(&n.pitch), "Invalid raw vocal event");
        last = n.end;
    }
    Ok(())
}

// Trimming only for evidence avoids penalizing light consonants or release tails.
// Never interpolate an unvoiced frame or fold pitches to the same octave.
fn candidate(n: Raw, other: &[Raw], hz: &[f64], game: bool) -> Option<Note> {
    let d = n.end - n.start;
    if !(0.08..=8.).contains(&d) || !(35.5..88.5).contains(&n.pitch) {
        return None;
    }
    let trim = (d * 0.12).min(0.04);
    let a = ((n.start + trim) * 100.).round() as usize;
    let b = ((n.end - trim) * 100.).round() as usize;
    if b > hz.len() || b < a + 6 {
        return None;
    }
    let frames = &hz[a..b];
    let support = |key: f64| {
        let center = 440. * ((key - 69.) / 12.).exp2();
        let tolerance = (0.55_f64 / 12.).exp2();
        frames.iter().filter(|&&f| f >= center/tolerance && f <= center*tolerance).count() as f64
            / frames.len() as f64
    };
    let mut key = n.pitch.round();
    let mut fraction = support(key);
    // Close to a rounding boundary let a stable absolute pitch choose the side.
    if game && (n.pitch - key).abs() >= 0.35 {
        let alt = key + (n.pitch - key).signum();
        let f = support(alt);
        if f > fraction + 0.2 && (36.0..=88.).contains(&alt) {
            key = alt;
            fraction = f;
        }
    }
    let first = other.partition_point(|o| o.end <= n.start);
    let mut agrees = false;
    let mut conflict = false;
    for o in other[first..].iter().take_while(|o| o.start < n.end) {
        let overlap = n.end.min(o.end) - n.start.max(o.start);
        if overlap < 0.55 * d.min(o.end - o.start) {
            continue;
        }
        if o.pitch.round() == key {
            agrees |= (n.start - o.start).abs() <= 0.09 && overlap >= 0.55 * d.max(o.end - o.start);
        } else {
            conflict = true;
        }
    }
    let (minimum, threshold) = if conflict {
        (0.16, 0.85)
    } else if agrees {
        (0.08, 0.60)
    } else if game {
        (0.14, 0.78)
    } else {
        (0.18, 0.85)
    };
    if d + 1e-9 < minimum || fraction < threshold {
        return None;
    }
    Some(Note {
        start: n.start, dur: d, midi: key as u8,
        source: if game { "game" } else { "rosvot" },
        agrees, f0_fraction: fraction, conflict,
    })
}

fn fuse(game: &[Raw], ros: &[Raw], hz: &[f64]) -> Result<Vec<Note>> {
    validate(game)?;
    validate(ros)?;
    ensure!(hz.len() <= 60100 && hz.iter().all(|f| (0.0..=2000.).contains(f)), "Invalid F0");
    let mut notes: Vec<_> = game.iter().filter_map(|&n| candidate(n, ros, hz, true)).collect();
    // GAME owns all accepted attacks. ROSVOT can fill holes but cannot steal
    // time from a retained GAME event or split a sustained pitch into ornaments.
    let count = notes.len();
    for n in ros.iter().filter_map(|&n| candidate(n, game, hz, false)) {
        let i = notes[..count].partition_point(|g| g.start + g.dur <= n.start + 1e-6);
        if i == count || notes[i].start >= n.start + n.dur - 1e-6 {
            notes.push(n);
        }
    }
    notes.sort_by(|a,b| a.start.total_cmp(&b.start));
    Ok(notes)
}

pub fn run(dir: &Path) -> Result<()> {
    let pitch: Pitch = read(&dir.join("lyrics-observations.json"))?;
    ensure!((pitch.hop_seconds - 0.01).abs() < 1e-9, "Expected 10 ms RMVPE frames");
    let game: Vec<Raw> = read(&dir.join("game/raw-notes.json"))?;
    let ros: Vec<Raw> = read(&dir.join("rosvot/raw-notes.json"))?;
    let notes = fuse(&game, &ros, &pitch.f0_hz)?;
    println!("{}", json!({
        "schema":1, "game_events":game.len(), "rosvot_events":ros.len(),
        "game_selected":notes.iter().filter(|n| n.source=="game").count(),
        "rosvot_selected":notes.iter().filter(|n| n.source=="rosvot").count(),
        "agreed":notes.iter().filter(|n| n.agrees).count(),
        "resolved_conflicts":notes.iter().filter(|n| n.conflict).count(),
        "notes":notes
    }));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn event(start: f64, pitch: f64) -> Raw { Raw {start, end:start+0.25, pitch} }

    #[test]
    fn game_first_and_ros_fills() {
        let a = event(0.,69.);
        let b = event(0.3,69.);
        let notes = fuse(&[a], &[a,b], &[440.;60]).unwrap();
        assert_eq!(notes.len(),2);
        assert!(notes[0].agrees);
        assert_eq!(notes[0].source,"game");
        assert_eq!(notes[1].source,"rosvot");
    }

    #[test]
    fn absolute_pitch_and_fractional_input() {
        let a = event(0.,69.);
        let b = event(0.,81.);
        let n = fuse(&[b], &[a], &[440.;25]).unwrap();
        assert_eq!(n[0].source,"rosvot");
        assert!(n[0].conflict);
        assert!(fuse(&[b], &[b], &[440.;25]).unwrap().is_empty());
        assert_eq!(fuse(&[event(0.,68.49)], &[], &[440.;25]).unwrap()[0].midi,69);
    }

    #[test]
    fn no_f0_only_or_unvoiced_invention() {
        let a = event(0.,69.);
        assert!(fuse(&[], &[], &[440.;25]).unwrap().is_empty());
        assert!(fuse(&[a], &[a], &[0.;25]).unwrap().is_empty());
        assert!(fuse(&[a,a], &[], &[440.;25]).is_err());
    }

    #[test]
    fn preserve_repeated_attacks() {
        let a = event(0.,69.);
        let b = event(0.25,69.);
        let long = Raw {end:0.5, ..a};
        assert_eq!(fuse(&[a,b], &[long], &[440.;50]).unwrap().len(),2);
        assert_eq!(fuse(&[long], &[a,b], &[440.;50]).unwrap().len(),1);
    }
}
