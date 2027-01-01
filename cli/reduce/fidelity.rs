//! Keep two independent melody paths in recording time. The cover is a candidate,
//! never a vote for its own correctness. No wholesale requantization or transposition.
use super::{select, Attack};
use anyhow::{ensure, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{fs, path::Path};

#[derive(Deserialize, Clone, Copy, Debug)]
struct Event(u8, f64, f64); // MIDI key, onset, duration
type Track = Vec<Event>;

#[derive(Deserialize)]
struct Evidence {
    schema: u8,
    game: Track,
    rosvot: Track,
    #[serde(default)]
    stars: Track,
    #[serde(default)]
    reference: Track,
    voice: Track,
    sung: Track,
    played: Track,
    band: Track,
    bass: Track,
    #[serde(default)]
    yourmt3: Track,
    #[serde(default)]
    transkun: Track,
}

impl Evidence {
    fn validate(&mut self) -> Result<()> {
        ensure!(self.schema == 3, "Expected fidelity-guide.json schema 3");
        for track in [&mut self.game, &mut self.rosvot, &mut self.stars, &mut self.reference, &mut self.voice, &mut self.sung,
                      &mut self.played, &mut self.band, &mut self.bass, &mut self.yourmt3, &mut self.transkun] {
            ensure!(track.len() <= 60000 && track.iter().all(|&Event(p,t,d)|
                (21..=108).contains(&p) && t >= 0. && d >= 0.02 && t+d <= 601.00001),
                "Invalid fidelity observations");
            track.sort_by(|a,b| a.1.total_cmp(&b.1));
            for (i,n) in track.iter().enumerate().skip(256) {
                ensure!(n.1 - track[i-256].1 > 0.2, "Excessive observation density");
            }
        }
        Ok(())
    }
}

// Very short attacks may finish before a second detector's onset. Require
// tighter onset agreement for these; keep the overlap test on sustained notes.
fn agrees(t: f64, d: f64, u: f64, length: f64) -> bool {
    let short = d.min(length);
    ((t+d).min(u+length)-t.max(u) >= 0.5*short)
        || (short < 0.060 && (t-u).abs() <= 0.035)
}

fn near(track: &[Event], event: Event) -> Option<Event> {
    let Event(p,t,d) = event;
    let first = track.partition_point(|e| e.1 < t-0.075);
    track[first..].iter().take_while(|e| e.1 <= t+0.075)
        .filter(|e| e.0==p && agrees(t,d,e.1,e.2))
        .min_by(|a,b| (a.1-t).abs().total_cmp(&(b.1-t).abs())).copied()
}

#[derive(Clone)]
struct Anchor {
    event: Event,
    votes: Vec<&'static str>,
    tight: bool,
}

// Weighted interval scheduling within each role. Conflicting attacks compete
// only with the same role. A singer cannot suppress an instrumental response.
fn path(tracks: &[(&'static str, &[Event])], vocal: bool) -> Vec<Anchor> {
    let mut candidates = vec![];
    for &(source, track) in tracks {
        if !vocal && source != "played" && source != "band" { continue; }
        for &event in track {
            if vocal && event.2 < 0.055 || !vocal && event.0 < 48 { continue; }
            let mut votes = vec![];
            let mut tight = vec![];
            for &(name, other) in tracks {
                if let Some(hit) = near(other, event) {
                    votes.push(name);
                    if (hit.1-event.1).abs() <= 0.04 && hit.2 >= 0.06 { tight.push(name); }
                } else if !vocal && source=="band" && name=="played" {
                    // A clean octave displacement can confirm the role of an existing
                    // instrumental attack, but cannot justify inserting a new key.
                    let Event(p,t,d) = event;
                    let first = other.partition_point(|e| e.1 < t-0.035);
                    let octaves = other[first..].iter().take_while(|e|e.1<=t+0.035)
                        .filter(|e|e.0.abs_diff(p)==12 && agrees(t,d,e.1,e.2)).count();
                    if octaves==1 { votes.push("played_octave"); }
                }
            }
            if votes.len() < 2 { continue; }
            // Accompaniment agreement alone is not evidence of a foreground line.
            if !vocal && !votes.contains(&"played") && !votes.contains(&"played_octave") && !votes.contains(&"transkun") { continue; }
            let strong = tight.len() >= 3 && if vocal {
                tight.contains(&"game") && (tight.contains(&"rosvot") || tight.contains(&"stars"))
            } else {
                tight.contains(&"played") && tight.contains(&"band")
            };
            candidates.push(Anchor { event, votes, tight: strong });
        }
    }
    candidates.sort_by(|a,b| a.event.1.total_cmp(&b.event.1));
    let mut score = vec![0usize; candidates.len()+1];
    let mut links = vec![None; candidates.len()];
    for (i,a) in candidates.iter().enumerate() {
        let t = a.event.1;
        let prev = candidates[..i].partition_point(|b| b.event.1 <= t-0.085);
        let gain = a.votes.len().pow(2)*10 + usize::from(a.tight)*4;
        score[i+1] = score[i];
        if score[prev]+gain > score[i] {
            score[i+1] = score[prev]+gain;
            links[i] = Some(prev);
        }
    }
    let mut result = vec![];
    let mut i = candidates.len();
    while i > 0 {
        i -= 1;
        if let Some(prev) = links[i] {
            result.push(candidates[i].clone());
            i = prev;
        }
    }
    result.reverse();
    result
}

fn nearby(notes: &[Attack], t: f64, tolerance: f64) -> impl Iterator<Item=usize> + '_ {
    let lo = notes.partition_point(|n| n.start < t-tolerance);
    let hi = notes.partition_point(|n| n.start <= t+tolerance);
    lo..hi
}

#[derive(Clone, Copy, PartialEq)]
enum Match { Unique(usize), Context(usize), Ambiguous, Missing }

// Only a bracketed, consistent register can resolve a doubled vocal attack.
// Do not propagate guesses, shift existing keys, or use these links for repairs.
fn vocal_context(notes: &[Attack], anchors: &[Anchor], links: &mut [Match], counts: &[usize]) {
    let strict = links.to_vec();
    for (i,a) in anchors.iter().enumerate() {
        if strict[i] != Match::Ambiguous { continue; }
        let Event(p,t,d) = a.event;
        let mut shifts = vec![];
        let mut sides = 0;
        for direction in [-1isize,1] {
            let mut k = i;
            while let Some(j) = k.checked_add_signed(direction) {
                if j>=anchors.len() { break; }
                let Event(q,u,_) = anchors[j].event;
                if (u-t).abs()>4. || (anchors[k].event.1-u).abs()>1.25 { break; }
                if let Match::Unique(n) = strict[j] {
                    shifts.push(i16::from(notes[n].pitch)-i16::from(q));
                    sides |= if j<i {1} else {2};
                }
                k = j;
            }
        }
        if sides!=3 || shifts.len()<3 || !shifts.iter().all(|s| *s==shifts[0]) { continue; }
        let choices: Vec<_> = nearby(notes,t,0.08).filter(|&j| {
            let n = notes[j];
            matches!(p.abs_diff(n.pitch),0|12) && agrees(t,d,n.start,n.duration)
        }).collect();
        if choices.len()!=2 { continue; }
        let (x,y) = (choices[0],choices[1]);
        if counts[x]!=1 || counts[y]!=1 || notes[x].pitch.abs_diff(notes[y].pitch)!=12
            || (notes[x].start-notes[y].start).abs()>0.03 { continue; }
        for j in choices {
            if i16::from(notes[j].pitch)-i16::from(p)==shifts[0] && (notes[j].start-t).abs()<=0.05 {
                links[i] = Match::Context(j);
            }
        }
    }
}

fn align(notes: &[Attack], anchors: &[Anchor], vocal: bool) -> Vec<Match> {
    let mut count = vec![0; notes.len()];
    let mut links = vec![];
    for a in anchors {
        let Event(p,t,d) = a.event;
        let mut hit = Match::Missing;
        for j in nearby(notes,t,0.08) {
            let n = notes[j];
            if matches!(p.abs_diff(n.pitch), 0|12) && agrees(t,d,n.start,n.duration) {
                count[j] += 1;
                hit = if hit==Match::Missing { Match::Unique(j) } else { Match::Ambiguous };
            }
        }
        links.push(hit);
    }
    for link in &mut links {
        if let Match::Unique(j) = *link {
            if count[j] > 1 { *link = Match::Ambiguous; }
        }
    }
    if vocal { vocal_context(notes,anchors,&mut links,&count); }
    links
}

fn coverage(notes: &[Attack], anchors: &[Anchor], vocal: bool) -> Value {
    let matches = align(notes,anchors,vocal);
    let contextual = matches.iter().filter(|m| matches!(m,Match::Context(_))).count();
    let (mut exact,mut matched,mut ambiguous) = (0,0,0);
    let mut offsets = vec![];
    let mut bins = std::collections::BTreeMap::<usize,[usize;2]>::new();
    let mut transitions = 0;
    let mut consistent = 0;
    let mut last: Option<(f64,i16)> = None;
    for (a,m) in anchors.iter().zip(matches) {
        let Event(p,t,_) = a.event;
        let bin = bins.entry((t/5.) as usize).or_default();
        bin[0] += 1;
        if let Match::Unique(j) | Match::Context(j) = m {
            bin[1] += 1;
            matched += 1;
            exact += usize::from(notes[j].pitch==p);
            offsets.push(((notes[j].start-t).abs()*1000.).round() as usize);
            let shift = i16::from(notes[j].pitch)-i16::from(p);
            if let Some((time,prev)) = last {
                if t-time < 1.5 {
                    transitions += 1;
                    consistent += usize::from(shift==prev);
                }
            }
            last = Some((t,shift));
        } else {
            ambiguous += usize::from(m==Match::Ambiguous);
            last = None;
        }
    }
    offsets.sort_unstable();
    let windows: Vec<_> = bins.iter().map(|(k,[n,m])|
        json!({"start":k*5,"anchors":n,"matched":m})).collect();
    let mut rates: Vec<_> = bins.values().filter(|v| v[0]>=3).map(|v|v[1] as f64/v[0] as f64).collect();
    rates.sort_by(f64::total_cmp);
    json!({"anchors":anchors.len(),"unique":matched-contextual,"contextual":contextual,"exact":exact,"ambiguous":ambiguous,
           "missing":anchors.len()-matched-ambiguous,"p95_onset_ms":offsets.get(offsets.len()*95/100),
           "adjacent_pairs":transitions,"interval_preserved":consistent,
           "worst_5s":rates.first(),"p10_5s":rates.get(rates.len()/10),"windows":windows})
}

// Only bridge an isolated hole in an already established phrase. Both neighbors
// must agree on register. Never layer over an existing/sustained key.
fn bridge(notes: &[Attack], lane: &[Anchor], links: &[Match], i: usize) -> Option<Attack> {
    if i == 0 || i+1 == lane.len() || !lane[i].tight { return None; }
    let Event(p,t,d) = lane[i].event;
    let (Match::Unique(l), Match::Unique(r)) = (links[i-1],links[i+1]) else { return None };
    let (left,right) = (notes[l],notes[r]);
    if !(0.12..=0.9).contains(&(t-left.start)) || !(0.12..=0.9).contains(&(right.start-t))
        || d < 0.12 || left.end()>t+0.07 || left.pitch!=lane[i-1].event.0 || right.pitch!=lane[i+1].event.0
        || !(53..=96).contains(&p) || p.abs_diff(left.pitch)>7 || p.abs_diff(right.pitch)>7 { return None; }
    let duration = d.min(right.start-t-0.012);
    if duration < 0.09 || nearby(notes,t,0.085).count() >= 4 { return None; }
    if notes.iter().take_while(|n| n.start<t+duration+0.03).any(|n|
        (n.pitch%12==p%12 && n.end()>t-0.04)
        || ((n.start-t).abs()<=0.095 && n.pitch.abs_diff(p)<=3)) { return None; }
    Some(Attack{pitch:p,start:t,duration,velocity:(left.velocity+right.velocity)*0.5})
}

pub(super) fn process(notes: &[Attack], file: &Path, out: &Path, playable: bool, report_only: bool) -> Result<Value> {
    ensure!(fs::metadata(file)?.len() <= 16*1024*1024, "Oversized fidelity guide");
    let mut g: Evidence = serde_json::from_slice(&fs::read(file)?)?;
    g.validate()?;
    let vocals = path(&[("game",&g.game),("rosvot",&g.rosvot),("stars",&g.stars),("voice",&g.voice),("sung",&g.sung)],true);
    let instruments = path(&[("played",&g.played),("band",&g.band),("yourmt3",&g.yourmt3),("transkun",&g.transkun)],false);
    let bass: Vec<_> = g.bass.iter().map(|&event|Anchor{event,votes:vec!["bass"],tight:false}).collect();
    let lanes = [("vocal",&vocals),("instrument",&instruments)];
    let matches = [align(notes,&vocals,true),align(notes,&instruments,false)];
    let mut protected = vec![false; notes.len()];
    for m in matches.iter().flatten() {
        if let Match::Unique(j) | Match::Context(j) = *m { protected[j] = true; }
    }
    let mut modified = notes.to_vec();
    let mut added: Vec<Attack> = vec![];
    let mut decisions = vec![];
    for (k,(role,lane)) in lanes.iter().enumerate() {
        for (i,a) in lane.iter().enumerate() {
            let Event(p,t,_) = a.event;
            let mut row = json!({"role":role,"time":t,"midi":p,"support":a.votes});
            let action = match matches[k][i] {
                Match::Ambiguous => "ambiguous",
                Match::Unique(j) | Match::Context(j) => {
                    let inferred = matches!(matches[k][i], Match::Context(_));
                    row["contextual"] = json!(inferred);
                    let n = notes[j];
                    row["source_index"] = json!(j);
                    row["before"] = json!(n.velocity);
                    // Relative balance, never a fixed target volume. Allow the other
                    // line to remain louder, but protect a masked line even in duets.
                    // A shared key receives the larger change rather than their sum.
                    let mask = nearby(notes,n.start,0.030)
                        .filter(|&q| q!=j && notes[q].pitch>48)
                        .map(|q| {
                            let margin = if !protected[q] {0.} else if k==0 {9.} else {15.};
                            notes[q].velocity - margin/127.
                        }).fold(0.,f64::max);
                    if !report_only && mask >= n.velocity && n.pitch>=48 {
                        let cap = if inferred {3.} else if k==0 {6.} else {4.};
                        let target = (mask+3./127.).min(n.velocity+cap/127.).min(1.);
                        modified[j].velocity = modified[j].velocity.max(target);
                    }
                    row["after"] = json!(modified[j].velocity);
                    if modified[j].velocity>n.velocity {"lifted"} else {"kept"}
                }
                Match::Missing => {
                    let repair = !report_only && notes.len()+added.len()<30000
                        && added.len() < notes.len().div_ceil(100)
                        && !added.iter().any(|n| (n.start-t).abs()<2.);
                    if let Some(n) = repair.then(||bridge(notes,lane,&matches[k],i)).flatten() {
                        added.push(n);
                        row["duration"]=json!(n.duration);
                        row["velocity"]=json!(n.velocity);
                        "restored"
                    } else { "missing" }
                }
            };
            row["action"] = json!(action);
            decisions.push(row);
        }
    }
    let mut records: Vec<_> = modified.into_iter().enumerate().map(|(i,n)|(n,Some(i),protected[i])).collect();
    records.extend(added.iter().map(|&n|(n,None,true)));
    records.sort_by(|a,b|a.0.start.total_cmp(&b.0.start).then(a.0.pitch.cmp(&b.0.pitch)));
    let mut arranged: Vec<_> = records.iter().map(|r|r.0).collect();
    let marks: Vec<_> = records.iter().map(|r| r.2 && !report_only).collect();
    let selection = if playable {
        select(&mut arranged,&marks,false).into_iter().map(|(i,h,d)|(i,Some(h),d)).collect::<Vec<_>>()
    } else {
        arranged.iter().enumerate().map(|(i,n)|(i,None,n.duration)).collect()
    };
    let mut result = vec![];
    let mut final_notes = vec![];
    for (j,hand,dur) in selection {
        let (mut n,original,_) = records[j];
        n.duration = dur;
        final_notes.push(n);
        let extra = original.is_none().then(||json!({"midi":n.pitch,"start":n.start,"origin":"consensus"}));
        result.push(json!([original,hand,dur,n.velocity,extra]));
    }
    let audit = |ns: &[Attack]| json!({"vocal":coverage(ns,&vocals,true),"instrument":coverage(ns,&instruments,false),
                                      "bass":coverage(ns,&bass,false),"notes":ns.len()});
    let mut report = json!({"schema":3,"report_only":report_only,"playable":playable,
        "before":audit(notes),"after":audit(&final_notes),"restored_before_reduction":added.len(),
        "dropped":records.len()-final_notes.len(),"decisions":decisions});
    if !g.reference.is_empty() || out.join("vocal-reference.json").exists() {
        let track: Vec<_> = g.reference.iter().map(|&event| Anchor {
            event, votes: vec![], tight: false
        }).collect();
        report["audio_reference"] = json!({
            "before": coverage(notes, &track, true),
            "after": coverage(&final_notes, &track, true),
        });
    }
    fs::write(out.join("fidelity-report.json"),serde_json::to_vec_pretty(&report)?)?;
    Ok(Value::Array(result))
}
