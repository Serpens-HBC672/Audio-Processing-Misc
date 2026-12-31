use super::{Control, Song};
use crate::Note;

#[derive(Default)]
pub(super) struct Pedals {
    damper: Vec<(f64,u8)>,
    ends: Vec<f64>,
    soft: Vec<(f64,u8)>,
    sostenuto: Vec<(f64,u8)>,
}

fn value(lane:&[(f64,u8)], t:f64)->u8 {
    let i=lane.partition_point(|e|e.0<=t);
    if i==0 {0} else {lane[i-1].1}
}

pub(super) fn lanes(song:&Song,end:f64)->[Pedals;16] {
    let mut result:[Pedals;16]=std::array::from_fn(|_|Pedals::default());
    for &Control{channel,controller,value,time} in &song.controls {
        let p=&mut result[channel as usize];
        match controller {
            64=>p.damper.push((time,value)),
            66=>p.sostenuto.push((time,value)),
            67=>p.soft.push((time,value)),
            121=>{
                p.damper.push((time,0));
                p.sostenuto.push((time,0));
                p.soft.push((time,0));
            }
            _=>{}
        }
    }
    let legacy=!song.controls.iter().any(|c|c.controller==64);
    for p in &mut result {
        if legacy {
            p.damper=song.sustain.iter().flat_map(|s|[(s.start,127),(s.end,0)]).collect();
        }
        let mut up=end;
        for &(t,v) in p.damper.iter().rev() {
            if v<64 { up=t; }
            p.ends.push(up);
        }
        p.ends.reverse();
    }
    result
}

impl Pedals {
    pub fn soft(&self,t:f64)->f32 { value(&self.soft,t) as f32/127. }

    pub fn release(&self,n:&Note,clear:bool)->(f64,f64) {
        let up=n.start+n.dur;
        let mut held=up;
        let i=self.damper.partition_point(|e|e.0<=up);
        let depth=value(&self.damper,up);
        if depth>=64 {
            held=held.max(self.ends[i-1]);
            // Partial pedal damps a released string sooner than a full depression.
            if depth<127 { held=held.min(up+0.15+1.85*((depth-64) as f64/63.).powi(2)); }
        }
        if clear {
            let cap=match n.midi { 0..=47=>0.19,48..=59=>0.34,_=>f64::INFINITY };
            held=held.min(up+cap);
        }
        // Sostenuto catches only keys already down at the pedal transition.
        let j=self.sostenuto.partition_point(|e|e.0<=up);
        if j>0 && self.sostenuto[j-1].1>=64 {
            let a=self.sostenuto[..j].iter().rposition(|e|e.1<64).map_or(0,|k|k+1);
            if self.sostenuto[a].0>=n.start {
                let until=self.sostenuto[j..].iter().find(|e|e.1<64).map_or(up+3.,|e|e.0);
                held=held.max(until);
            }
        }
        let tail=if clear {
            match n.midi {0..=47=>0.17,48..=59=>0.21,60..=71=>0.26,_=>0.32}
        } else {0.35};
        let half=if depth<64 {depth as f64/63.*0.18} else {0.};
        (held,tail+half)
    }
}

#[test]
fn controls_are_channel_specific_and_do_not_cut_the_key() {
    let song:Song=serde_json::from_str(r#"{"notes":[{"midi":39,"start":0.1,"dur":0.5,"vel":0.8}],
        "controls":[{"channel":0,"controller":64,"time":0.2,"value":127},
                    {"channel":1,"controller":64,"time":0.2,"value":40},
                    {"channel":0,"controller":64,"time":2,"value":0}]}"#).unwrap();
    let lanes=lanes(&song,3.);
    let n=&song.notes[0];
    assert_eq!(lanes[0].release(n,false).0,2.);
    assert!((lanes[0].release(n,true).0-0.79).abs()<1e-6);
    assert_eq!(lanes[1].release(n,true).0,0.6);
    assert!(lanes[1].release(n,true).1>lanes[2].release(n,true).1);
}
