//! SMF 0/1, metrical time. Keep track/channel identities and sub-frame releases.
use anyhow::{bail, ensure, Context, Result};
use std::collections::VecDeque;

#[derive(Default, Debug)]
pub(super) struct Note {
    pub start: u64,
    pub end: u64,
    pub pitch: u8,
    pub vel: u8,
    pub group: usize,
}

struct Reader<'a>(&'a [u8]);
impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        ensure!(self.0.len() >= n, "Truncated MIDI");
        let (part, rest) = self.0.split_at(n);
        self.0 = rest;
        Ok(part)
    }
    fn byte(&mut self) -> Result<u8> {
        Ok(self.take(1)?[0])
    }
    fn variable(&mut self) -> Result<usize> {
        let mut value = 0;
        for _ in 0..4 {
            let b = self.byte()?;
            value = value * 128 + (b & 127) as usize;
            if b < 128 { return Ok(value); }
        }
        bail!("Invalid MIDI variable-length value")
    }
    fn chunk(&mut self, name: &[u8]) -> Result<&'a [u8]> {
        ensure!(self.take(4)? == name, "Invalid MIDI chunk");
        let n = u32::from_be_bytes(self.take(4)?.try_into()?);
        self.take(n as usize)
    }
}

pub(super) fn read(bytes: &[u8]) -> Result<(Vec<Note>, u64)> {
    let mut file = Reader(bytes);
    let h = file.chunk(b"MThd")?;
    ensure!(h.len() >= 6 && h[0] == 0 && h[1] <= 1, "Expected SMF 0 or 1");
    let ppq = u16::from_be_bytes([h[4], h[5]]) as u64;
    ensure!((1..32768).contains(&ppq), "Expected PPQ time division");
    let mut notes: Vec<Note> = Vec::new();
    let mut tempos = vec![(0u64, 500000u64)];
    let mut groups = 0;
    let mut last = 0;
    let mut unmatched = 0;
    for _ in 0..u16::from_be_bytes([h[2], h[3]]) {
        let mut r = Reader(file.chunk(b"MTrk")?);
        let mut open = vec![VecDeque::<usize>::new(); 2048];
        let mut tick = 0u64;
        let mut status = 0;
        let mut used = [false; 16];
        let first = notes.len();
        while !r.0.is_empty() {
            tick += r.variable()? as u64;
            if *r.0.first().context("Missing event")? >= 128 { status = r.byte()?; }
            match status {
                0xff | 0xf0 | 0xf7 => {
                    let kind = if status == 255 { Some(r.byte()?) } else { None };
                    let size = r.variable()?;
                    let data = r.take(size)?;
                    status = 0;
                    if kind == Some(81) {
                        ensure!(size == 3, "Invalid tempo");
                        let tempo = u32::from_be_bytes([0,data[0],data[1],data[2]]);
                        ensure!(tempo > 0, "Zero tempo");
                        tempos.push((tick, tempo as u64));
                    }
                    if kind == Some(47) { break; }
                }
                128..=239 => {
                    let ch = (status & 15) as usize;
                    let pitch = r.byte()?;
                    let vel = if matches!(status >> 4, 12 | 13) { 0 } else { r.byte()? };
                    ensure!(pitch < 128 && vel < 128, "Invalid channel event");
                    let queue = &mut open[ch * 128 + pitch as usize];
                    match status >> 4 {
                        9 if vel > 0 => {
                            used[ch] = true;
                            queue.push_back(notes.len());
                            notes.push(Note { start:tick, end:tick+1, pitch,vel,group:ch });
                        }
                        8 | 9 => if let Some(i) = queue.pop_front() {
                            notes[i].end = tick.max(notes[i].start+1);
                        } else { unmatched += 1; },
                        _ => {}
                    }
                }
                _ => bail!("Unsupported event or missing running status"),
            }
        }
        last = last.max(tick);
        let mut ids = [0;16];
        for (ch, on) in used.into_iter().enumerate() {
            if on { ids[ch] = groups; groups += 1; }
        }
        for note in &mut notes[first..] { note.group = ids[note.group]; }
    }
    ensure!(!notes.is_empty(), "No notes");
    tempos.sort_by_key(|t| t.0);
    let mut map = vec![(0u64,0u128,500000u64)];
    for (tick, tempo) in tempos {
        let &(prev, time, rate) = map.last().unwrap();
        map.push((tick, time + (tick-prev) as u128 * rate as u128, tempo));
    }
    let micros = |t| -> Result<u64> {
        let (start, base, rate) = map[map.partition_point(|m| m.0 <= t)-1];
        Ok(((base + (t-start) as u128 * rate as u128) / ppq as u128).try_into()?)
    };
    for n in &mut notes {
        last = last.max(n.end);
        n.start = micros(n.start)?;
        n.end = micros(n.end)?;
    }
    notes.sort_by_key(|n| n.start);
    println!("notes={} groups={} unmatched_off={}",notes.len(),groups,unmatched);
    Ok((notes, micros(last)?))
}

#[test]
fn running_status_overlap_and_tempo() {
    let mut file = b"MThd\0\0\0\x06\0\0\0\x01\0\x60MTrk".to_vec();
    let track = [0,144,0,8,1,0,9,1,0,0,0,255,81,3,3,208,144,1,144,0,0,0,255,47,0];
    file.extend((track.len() as u32).to_be_bytes());
    file.extend(track);
    let (n, end) = read(&file).unwrap();
    assert_eq!((n.len(),n[0].end,n[1].end,end),(2,10416,13020,13020));
    assert!(read(&file[..file.len()-1]).is_err());
}
