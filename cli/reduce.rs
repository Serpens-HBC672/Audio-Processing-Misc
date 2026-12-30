//! Two-hand reduction for the CLI. Keep source indices so the MIDI bridge
//! can preserve articulation, track/channel metadata and arbitrary user fields.
mod guide;
mod fidelity;
use anyhow::{ensure, Context, Result};
use serde::Deserialize;
use std::io::{BufRead, BufReader, BufWriter, Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};

#[derive(Deserialize, Clone, Copy)]
struct Attack {
    pitch: u8,
    start: f64,
    duration: f64,
    velocity: f64,
}
impl Attack {
    fn end(self) -> f64 {
        self.start + self.duration
    }
    fn overlaps(self, other: Self) -> bool {
        self.end() > other.start && self.start < other.end()
    }
}

type Selection = Vec<(usize, usize, f64)>;

fn reduce(notes: &mut [Attack]) -> Selection {
    select(notes, &[], false)
}

fn select(notes: &mut [Attack], lead: &[bool], lookahead: bool) -> Selection {
    let mut next = 0;
    let mut active: [Vec<usize>; 2] = [Vec::new(), Vec::new()];
    let mut last = [48u8, 72];
    let mut kept = Vec::with_capacity(notes.len());
    let mut order: Vec<usize> = (0..notes.len()).collect();
    let mut i = 0;
    while i < notes.len() {
        // Group slightly staggered onsets while retaining each attack's exact time.
        let t = notes[i].start;
        let (mut lo, mut hi) = (notes[i].pitch, notes[i].pitch);
        let mut mask = 0u128;
        let mut end = i;
        while end < notes.len() && notes[end].start - t <= 0.022 {
            let n = notes[end];
            let bit = 1u128 << n.pitch;
            if n.start > t && mask & bit != 0 {
                break;
            }
            mask |= bit;
            hi = hi.max(n.pitch);
            lo = lo.min(n.pitch);
            end += 1;
        }
        for hand in &mut active {
            hand.retain(|&j| notes[j].end() > t);
        }
        let guided = !lead.is_empty() && lead[i..end].contains(&true);
        let (first, second) = if guided { (lo, hi) } else { (hi, lo) };
        let priority = |idx: usize| {
            if lead.get(idx) == Some(&true) {
                return 0;
            }
            let p = notes[idx].pitch;
            if p == first {
                1
            } else if p == second {
                2
            } else {
                3
            }
        };
        // The input is already sorted by (start, pitch); stable ties retain that order.
        order[i..end].sort_by(|&a, &b| {
            priority(a)
                .cmp(&priority(b))
                .then_with(|| notes[b].velocity.total_cmp(&notes[a].velocity))
        });
        // Only the lookahead candidate reserves space for a nearby confirmed lead.
        let future = if lookahead {
            next = next.max(end);
            while next < notes.len() && !lead[next] {
                next += 1;
            }
            notes.get(next).copied().filter(|n| n.start - t <= 0.20)
        } else {
            None
        };
        for &idx in &order[i..end] {
            let n = notes[idx];
            if active
                .iter()
                .flatten()
                .any(|&j| notes[j].pitch == n.pitch && notes[j].start == n.start)
            {
                continue;
            }
            for &j in active.iter().flatten() {
                let prev = &mut notes[j];
                if prev.pitch == n.pitch && prev.start < n.start && prev.end() > n.start {
                    prev.duration = n.start - prev.start;
                }
            }
            let mut best = None;
            let mut cost = u16::MAX;
            'hand: for hand in 0..2 {
                if lead.get(idx) != Some(&true) {
                    if let Some(target) = future {
                        if n.overlaps(target)
                            && ((hand == 1 && n.pitch.abs_diff(target.pitch) > 12)
                                || (hand == 0 && n.pitch >= target.pitch))
                        {
                            continue;
                        }
                    }
                }
                // A low-register lead may still need the right hand to keep the bass reachable.
                if hand == 0
                    && (n.pitch == hi || lead.get(idx) == Some(&true))
                    && n.pitch - lo > 12
                    && active[1].is_empty()
                {
                    continue;
                }
                let crosses = |p: u8| {
                    if hand == 0 {
                        p <= n.pitch
                    } else {
                        p >= n.pitch
                    }
                };
                if active[1 - hand]
                    .iter()
                    .any(|&j| n.overlaps(notes[j]) && crosses(notes[j].pitch))
                {
                    continue;
                }
                let (mut low, mut high, mut count) = (n.pitch, n.pitch, 1);
                for &j in &active[hand] {
                    if !n.overlaps(notes[j]) {
                        continue;
                    }
                    let p = notes[j].pitch;
                    low = low.min(p);
                    high = high.max(p);
                    count += 1;
                    if count > 5 || high - low > 12 || p == n.pitch {
                        continue 'hand;
                    }
                }
                // Quarter-semitone units retain the original 1.25 crossing penalty exactly.
                let penalty = if hand == 0 {
                    n.pitch.saturating_sub(60)
                } else {
                    60u8.saturating_sub(n.pitch)
                };
                let distance = 4 * u16::from(n.pitch.abs_diff(last[hand])) + 5 * u16::from(penalty);
                if distance < cost {
                    cost = distance;
                    best = Some(hand);
                }
            }
            if let Some(hand) = best {
                last[hand] = n.pitch;
                active[hand].push(idx);
                kept.push((idx, hand));
            }
        }
        i = end;
    }
    kept.sort_unstable_by_key(|&(idx, _)| idx);
    kept.into_iter()
        .map(|(j, side)| (j, side, notes[j].duration))
        .collect()
}

// Exchange one bounded JSON line with the existing import/export process. No
// temporary note files or extra subprocess. Drop stdin before waiting for exit.
pub fn prepare(command: &mut Command, guide: Option<&Path>, out: &Path, playable: bool, report_only: bool, dual: bool) -> Result<()> {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let exchange = (|| -> Result<()> {
        let mut request = String::new();
        let mut reader = BufReader::new(child.stdout.take().unwrap()).take(4 * 1024 * 1024);
        reader.read_line(&mut request)?;
        ensure!(
            request.ends_with('\n'),
            "MIDI bridge did not return valid input"
        );
        let mut notes: Vec<Attack> = serde_json::from_str(&request).context("Invalid note data")?;
        ensure!(
            (1..=30000).contains(&notes.len())
                && notes.iter().all(|n| (21..=108).contains(&n.pitch)),
            "Invalid note count or keyboard range"
        );
        if let Some(path) = guide.filter(|_| dual) {
            let result = fidelity::process(&notes, path, out, playable, report_only)?;
            let mut writer = BufWriter::new(child.stdin.take().unwrap());
            serde_json::to_writer(&mut writer, &result)?;
            writer.flush()?;
            return Ok(());
        }
        let mut velocities: Vec<_> = notes.iter().map(|n| n.velocity).collect();
        if let Some(path) = guide {
            if !playable || report_only {
                velocities = guide::velocities(&notes, path, out, !report_only)?;
            }
        }
        let result: Vec<_> = if playable {
            let selected = match guide {
                Some(path) if !report_only => guide::apply(&notes, path, out)?,
                _ => reduce(&mut notes),
            };
            eprintln!("Two-hand reduction, dropped: {}", notes.len() - selected.len());
            selected.into_iter().map(|(i,hand,dur)| (i,Some(hand),dur,velocities[i])).collect()
        } else {
            notes.iter().enumerate().map(|(i,n)| (i,None,n.duration,velocities[i])).collect()
        };
        let mut writer = BufWriter::new(child.stdin.take().unwrap());
        serde_json::to_writer(&mut writer, &result)?;
        writer.flush()?;
        Ok(())
    })();
    if exchange.is_err() {
        let _ = child.kill();
    }
    let status = child.wait()?;
    exchange?;
    ensure!(status.success(), "MIDI/score export failed: {status}");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn attack(pitch: u8, start: f64) -> Attack {
        Attack {
            pitch,
            start,
            duration: 1.,
            velocity: 0.8,
        }
    }
    #[test]
    fn preserves_repeated_key_and_clips_previous_release() {
        let mut notes = [attack(60, 0.), attack(60, 0.), attack(60, 0.018)];
        let kept = reduce(&mut notes);
        assert_eq!(kept.len(), 2);
        assert_eq!(kept[0].2, 0.018);
        assert_eq!(kept[1].0, 2);
    }
    #[test]
    fn dense_chord_keeps_extremes_and_obeys_reach() {
        let mut notes: Vec<_> = (21..=108).map(|p| attack(p, 0.)).collect();
        let kept = reduce(&mut notes);
        assert_eq!(kept[0].0, 0);
        assert_eq!(kept.last().unwrap().0, 87);
        for hand in 0..2 {
            let indices: Vec<_> = kept.iter().filter(|t| t.1 == hand).map(|t| t.0).collect();
            assert!(indices.len() <= 5);
            assert!(indices.last().unwrap() - indices[0] <= 12);
        }
    }
}
