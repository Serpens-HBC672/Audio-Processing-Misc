//! Protect only evidence that survives both vocal review and alignment to Cover V2.
//! Never insert a pitch, transpose an octave, or move an attack to fit the guide.
use super::{reduce, select, Attack, Selection};
use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{fs, path::Path};

#[derive(Deserialize)]
struct Guide {
    schema: u8,
    notes: Vec<Cue>,
}

#[derive(Deserialize)]
struct Cue {
    midi: u8,
    start: f64,
    dur: f64,
}

#[derive(Default, Serialize)]
struct Stats {
    retained: usize,
    lead: usize,
    low_register: usize,
    rapid_jumps: usize,
    rapid_repeats: usize,
}

fn stats(notes: &[Attack], kept: &Selection, marks: &[bool]) -> Stats {
    let mut last: [Option<Attack>; 2] = [None, None];
    let mut keys = [-1.0; 128];
    let mut result = Stats::default();
    for &(i, hand, _) in kept {
        let n = notes[i];
        result.retained += 1;
        result.lead += usize::from(marks[i]);
        result.low_register += usize::from(n.pitch <= 55);
        if let Some(prev) = last[hand] {
            let dt = n.start - prev.start;
            if dt > 0.022 && dt < 0.15 && n.pitch.abs_diff(prev.pitch) > 12 {
                result.rapid_jumps += 1;
            }
        }
        last[hand] = Some(n);
        let key = &mut keys[n.pitch as usize];
        if n.start - *key < 0.08 {
            result.rapid_repeats += 1;
        }
        *key = n.start;
    }
    result
}

// Compare both directions. A repeated note near a boundary is not an invitation
// to guess which attack belongs to the singer.
fn align(notes: &[Attack], cues: &[Cue], octave: bool) -> Result<(Vec<bool>, Vec<Option<usize>>, Vec<usize>)> {
    let mut multiplicity = Vec::new();
    let mut counts = vec![0; notes.len()];
    let mut links = Vec::new();
    let mut previous_end = 0.0;
    for cue in cues {
        ensure!(
            (21..=108).contains(&cue.midi)
                && cue.start >= 0.0
                && cue.start + 0.000001 >= previous_end
                && cue.dur >= 0.09
                && cue.start + cue.dur <= 601.0,
            "Expected ordered, monophonic vocal evidence within 601 seconds"
        );
        previous_end = cue.start + cue.dur;
        let first = notes.partition_point(|n| n.start < cue.start - 0.08);
        let mut candidates = 0;
        let mut only = None;
        for (i, n) in notes.iter().enumerate().skip(first) {
            if n.start > cue.start + 0.08 {
                break;
            }
            let overlap = n.end().min(previous_end) - n.start.max(cue.start);
            if (n.pitch == cue.midi || octave && n.pitch.abs_diff(cue.midi) == 12) && n.duration >= 0.06 && overlap >= 0.5 * n.duration.min(cue.dur) {
                counts[i] += 1;
                candidates += 1;
                only = Some(i);
            }
        }
        multiplicity.push(candidates);
        links.push(if candidates == 1 { only } else { None });
    }
    let mut marks = vec![false; notes.len()];
    for link in &mut links {
        if let Some(i) = *link {
            if counts[i] == 1 {
                marks[i] = true;
            } else {
                *link = None;
            }
        }
    }
    Ok((marks, links, multiplicity))
}

fn present(kept: &Selection, len: usize) -> Vec<bool> {
    let mut yes = vec![false; len];
    for &(i, _, _) in kept {
        yes[i] = true;
    }
    yes
}

fn evaluate(notes: &[Attack], cues: &[Cue]) -> Result<(Selection, serde_json::Value)> {
    let (marks, links, _) = align(notes, cues, false)?;
    let baseline = reduce(&mut notes.to_vec());
    let original = present(&baseline, notes.len());
    let before = stats(notes, &baseline, &marks);
    let matched = marks.iter().filter(|&&m| m).count();
    let mut best = baseline;
    let mut strategy = "baseline";
    let mut trials = Vec::new();
    if before.lead < matched {
        for (name, reserve) in [("priority", false), ("lookahead", true)] {
            let trial = select(&mut notes.to_vec(), &marks, reserve);
            let selected = present(&trial, notes.len());
            let after = stats(notes, &trial, &marks);
            let loses_core = notes.iter().enumerate().any(|(i, n)| {
                original[i] && !selected[i] && (marks[i] || n.pitch <= 55)
            });
            let safe = !loses_core
                && after.rapid_jumps <= before.rapid_jumps
                && after.rapid_repeats <= before.rapid_repeats;
            let current = stats(notes, &best, &marks);
            if safe && after.lead > before.lead
                && (after.lead, after.retained) > (current.lead, current.retained)
            {
                strategy = name;
                best = trial;
            }
            trials.push(json!({"strategy": name, "safe": safe, "loses_core": loses_core, "metrics": after}));
        }
    }
    let selected = present(&best, notes.len());
    let mut decisions = Vec::new();
    for (cue, link) in cues.iter().zip(&links) {
        let action = match link {
            None => "unmatched_or_ambiguous",
            Some(i) if !selected[*i] => "dropped",
            Some(i) if original[*i] => "retained",
            Some(_) => "rescued",
        };
        decisions.push(json!({"time":cue.start, "midi":cue.midi, "source_index":link, "action":action}));
    }
    let report = json!({
        "schema": 1, "strategy": strategy, "source_notes": notes.len(),
        "eligible": cues.len(), "matched": matched, "baseline": before,
        "trials": trials, "final": stats(notes, &best, &marks), "decisions": decisions
    });
    Ok((best, report))
}

fn read(path: &Path) -> Result<Guide> {
    let meta = fs::metadata(path)?;
    ensure!(meta.is_file() && meta.len() <= 4 * 1024 * 1024, "Invalid guide file");
    let data: Guide = serde_json::from_slice(&fs::read(path)?)?;
    ensure!(data.schema == 1 && data.notes.len() <= 30000, "Unsupported guide");
    Ok(data)
}

pub(super) fn apply(notes: &[Attack], path: &Path, out: &Path) -> Result<Selection> {
    let data = read(path)?;
    let (kept, report) = evaluate(notes, &data.notes)?;
    eprintln!(
        "Vocal guide: {} eligible, {} matched, retained {} -> {} ({})",
        report["eligible"], report["matched"], report["baseline"]["lead"],
        report["final"]["lead"], report["strategy"]
    );
    serde_json::to_writer_pretty(fs::File::create_new(out.join("lead-report.json"))?, &report)?;
    Ok(kept)
}

// Calculate every gain from the unmodified input. Ambiguous matches are
// useful diagnostics but may be a bass doubling or accompaniment.
fn studio(notes: &[Attack], cues: &[Cue], enhance: bool) -> Result<(Vec<f64>, serde_json::Value)> {
    let (lead, links, counts) = align(notes, cues, true)?;
    let mut velocities: Vec<f64> = notes.iter().map(|n| n.velocity).collect();
    let mut decisions = Vec::with_capacity(cues.len());
    let (mut exact, mut top, mut matched, mut changed) = (0, 0, 0, 0);
    for ((cue, link), count) in cues.iter().zip(links).zip(counts) {
        let Some(i) = link else {
            let action = if count == 0 { "missing" } else { "ambiguous" };
            decisions.push(json!({"time":cue.start, "midi":cue.midi, "action":action, "candidates":count}));
            continue;
        };
        let note = notes[i];
        let mut highest = note.pitch;
        let mut loudest = 0.;
        let first = notes.partition_point(|n| n.start < note.start - 0.022);
        for (j, other) in notes.iter().enumerate().skip(first) {
            if other.start > note.start + 0.022 { break; }
            highest = highest.max(other.pitch);
            if !lead[j] && other.pitch > 55 && other.velocity > loudest {
                loudest = other.velocity;
            }
        }
        matched += 1;
        exact += usize::from(note.pitch == cue.midi);
        top += usize::from(highest == note.pitch);
        if enhance && note.pitch > 55 && loudest >= note.velocity {
            velocities[i] = (loudest + 6./127.).min(note.velocity + 8./127.).min(1.);
        }
        let boosted = velocities[i] > note.velocity;
        changed += usize::from(boosted);
        decisions.push(json!({"time":cue.start, "midi":cue.midi, "source_index":i,
            "shift": i16::from(note.pitch)-i16::from(cue.midi), "top":highest==note.pitch,
            "action":if boosted {"boosted"} else {"unchanged"},
            "before":note.velocity, "after":velocities[i]}));
    }
    let ratio = |n:usize| if cues.is_empty() {None} else {Some(n as f64 / cues.len() as f64)};
    Ok((velocities,json!({"schema":2,"strategy":if enhance {"enhance"} else {"report"},
        "eligible":cues.len(),"source_notes":notes.len(),"matched":matched,"boosted":changed,
        "unique_exact_rate":ratio(exact),"unique_octave_rate":ratio(matched),
        "unique_top_rate":ratio(top),"decisions":decisions})))
}

pub(super) fn velocities(notes: &[Attack], path: &Path, out: &Path, enhance: bool) -> Result<Vec<f64>> {
    let (values, report) = studio(notes, &read(path)?.notes, enhance)?;
    serde_json::to_writer_pretty(fs::File::create_new(out.join("lead-report.json"))?, &report)?;
    Ok(values)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn note(pitch: u8, start: f64) -> Attack {
        Attack { pitch, start, duration: 0.5, velocity: 0.8 }
    }
    fn cue(start: f64) -> Cue {
        Cue { midi: 65, start, dur: 0.45 }
    }
    #[test]
    fn studio_only_adjusts_unambiguous_non_bass_velocity() {
        let notes = [note(40,0.), note(62,0.), note(77,0.)];
        let (v, report) = studio(&notes, &[cue(0.)], true).unwrap();
        assert_eq!(report["boosted"], 1);
        assert_eq!(&v[..2], &[0.8, 0.8]);
        assert!((v[2]-0.8-6./127.).abs()<1e-8);
        for cues in [vec![], vec![Cue { midi: 40, ..cue(0.) }], vec![Cue { midi: 70, ..cue(0.) }]] {
            assert_eq!(studio(&notes,&cues,true).unwrap().0, vec![0.8;3]);
        }
        assert_eq!(studio(&notes,&[cue(0.)],false).unwrap().0, vec![0.8;3]);
        let doubled = [note(65,0.), note(77,0.), note(80,0.)];
        assert_eq!(studio(&doubled,&[cue(0.)],true).unwrap().1["decisions"][0]["action"],"ambiguous");
    }

    #[test]
    fn melody_beats_high_decoration_without_losing_bass() {
        let chord = [note(40, 0.), note(65, 0.), note(88, 0.)];
        let (kept, report) = evaluate(&chord, &[cue(0.)]).unwrap();
        assert_eq!(kept, vec![(0, 0, 0.5), (1, 1, 0.5)]);
        assert_eq!(report["decisions"][0]["action"], "rescued");
    }
    #[test]
    fn low_lead_uses_right_hand_when_left_must_cover_bass() {
        let notes = [note(36, 0.), note(53, 0.), note(88, 0.)];
        let low = Cue { midi: 53, ..cue(0.) };
        let (kept, _) = evaluate(&notes, &[low]).unwrap();
        assert_eq!(kept, vec![(0, 0, 0.5), (1, 1, 0.5)]);
    }
    #[test]
    fn veto_displacing_a_retained_low_register_attack() {
        let notes = [note(36, 0.), note(52, 0.), note(65, 0.12)];
        let (kept, report) = evaluate(&notes, &[cue(0.12)]).unwrap();
        assert_eq!(report["strategy"], "baseline");
        assert_eq!(report["trials"][1]["loses_core"], true);
        assert_eq!(kept, reduce(&mut notes.to_vec()));
    }
    #[test]
    fn reserve_space_for_upcoming_melody() {
        let notes = [note(40, 0.), note(88, 0.), note(65, 0.15)];
        let (_, report) = evaluate(&notes, &[cue(0.15)]).unwrap();
        assert_eq!(report["strategy"], "lookahead");
        assert_eq!(report["final"]["lead"], 1);
    }
    #[test]
    fn no_guide_or_only_octave_or_ambiguous_matches_leave_baseline_intact() {
        let chord = [note(40, 0.), note(77, 0.), note(88, 0.)];
        for cues in [vec![], vec![cue(0.)], vec![cue(0.2)]] {
            let (result, report) = evaluate(&chord, &cues).unwrap();
            assert_eq!(result, reduce(&mut chord.to_vec()));
            assert_eq!(report["matched"], 0);
        }
        let repeated = [note(65, 0.), note(65, 0.06)];
        assert_eq!(evaluate(&repeated, &[cue(0.)]).unwrap().1["matched"], 0);
        assert!(evaluate(&repeated, &[cue(0.1), cue(0.)]).is_err());
    }
}
