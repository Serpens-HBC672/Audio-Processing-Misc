//! Channel volume, expression and stereo balance. Changes apply even to held notes.
use super::{frame, Control};

#[derive(Clone, Copy)]
struct Change {
    at: usize,
    from: [f32; 2],
    to: [f32; 2],
}

impl Change {
    fn gain(&self, at: usize) -> [f32; 2] {
        // Slew for 5 ms to avoid a click on abrupt CC changes.
        let elapsed = at.saturating_sub(self.at);
        if elapsed >= 220 {
            return self.to;
        }
        let f = elapsed as f32 / 220.;
        std::array::from_fn(|i| self.from[i] + (self.to[i] - self.from[i]) * f)
    }
}

#[derive(Default)]
pub(super) struct Lane {
    events: Vec<Change>,
}

pub(super) fn lanes(controls: &[Control], shift: f64) -> [Lane; 16] {
    let mut result: [Lane; 16] = std::array::from_fn(|_| Lane::default());
    let mut state = [(127u8, 127u8, 64u8); 16];
    for c in controls {
        let ch = c.channel as usize;
        let (volume, expression, pan) = &mut state[ch];
        match c.controller {
            7 => *volume = c.value,
            11 => *expression = c.value,
            10 => *pan = c.value,
            121 => *expression = 127,
            _ => continue,
        }
        let gain = (*volume as f32 * *expression as f32) / (127. * 127.);
        // Preserve the recorded stereo field at center, attenuate the opposite side.
        let to = [gain * ((127 - *pan) as f32 / 63.).min(1.),
                  gain * (*pan as f32 / 64.).min(1.)];
        let at = frame(c.time + shift);
        let lane = &mut result[ch].events;
        let from = if at == 0 { to } else {
            lane.last().map_or([1.; 2], |e| e.gain(at))
        };
        lane.push(Change { at, from, to });
    }
    result
}

impl Lane {
    pub fn cursor(&self, start: usize) -> impl FnMut(usize) -> [f32; 2] + '_ {
        let mut next = self.events.partition_point(|e| e.at <= start);
        move |at| {
            while next < self.events.len() && self.events[next].at <= at {
                next += 1;
            }
            if next == 0 { [1.; 2] } else { self.events[next - 1].gain(at) }
        }
    }
}

#[test]
fn expression_changes_during_a_note_and_resets_per_channel() {
    let controls: Vec<Control> = serde_json::from_str(r#"[
        {"time":0,"channel":2,"controller":7,"value":100},
        {"time":0,"channel":2,"controller":10,"value":127},
        {"time":1,"channel":2,"controller":11,"value":0},
        {"time":2,"channel":2,"controller":121,"value":0}
    ]"#).unwrap();
    let lanes = lanes(&controls, 0.);
    let mut gain = lanes[2].cursor(0);
    assert_eq!(gain(0), [0., 100./127.]);
    assert!(gain(44100 + 110)[1] > 0.);
    assert_eq!(gain(44100 + 220), [0.; 2]);
    assert_eq!(gain(88200 + 220), [0., 100./127.]);
    assert_eq!(lanes[0].cursor(0)(60000), [1.; 2]);
}
