//! Opt-in acoustic piano renderer. MIDI and score data are never rewritten here.
pub(crate) mod bank;
mod pedal;
mod output;
mod expression;

use crate::Song;
use anyhow::{ensure, Result};
use serde::Deserialize;
use std::{collections::BTreeMap, path::Path};

const RATE:usize=44100;
fn frame(t:f64)->usize { (t*RATE as f64).round() as usize }

#[derive(Clone, Copy, Deserialize)]
pub(crate) struct Control {
    pub(crate) time:f64,
    channel:u8,
    pub(crate) controller:u8,
    value:u8,
}

#[derive(Clone, Copy, Debug, PartialEq, clap::ValueEnum)]
enum Sound { Lite, Full, Dynamic, Clarity, Master, Concert }

#[derive(clap::Args)]
pub(crate) struct Options {
    /// Lite uses the bundled MP3 bank. Other profiles require piano install-samples.
    #[arg(long, value_enum, default_value="lite")]
    sound:Sound,
    /// Render a trusted local SFZ with sfizz_render instead of the bundled instrument.
    #[arg(long, conflicts_with="sound")]
    sfz:Option<std::path::PathBuf>,
    /// Target LUFS. Gain is capped to leave 1.8 dB true-peak headroom.
    #[arg(long, allow_hyphen_values=true,value_parser=clap::value_parser!(i32).range(-40..=-10))]
    lufs:Option<i32>,
    /// Key-release noise level in percent (0 to 100).
    #[arg(long, value_parser=clap::value_parser!(u8).range(0..=100))]
    hammer:Option<u8>,
    /// Pedal action noise in percent (0 to 100).
    #[arg(long, value_parser=clap::value_parser!(u8).range(0..=100))]
    pedal_noise:Option<u8>,
    /// Release string resonance level in percent (0 to 100).
    #[arg(long, value_parser=clap::value_parser!(u8).range(0..=100))]
    resonance:Option<u8>,
    /// Stereo early reflection level in percent (0 to 100).
    #[arg(long, value_parser=clap::value_parser!(u8).range(0..=100))]
    room:Option<u8>,
}

struct Voice {
    channel:usize,
    at:usize,
    held:usize,
    tail:usize,
    pitch:i16,
    gain:f32,
}
impl Voice {
    fn play(&self,pcm:&[f32],out:&mut [[f32;2]],lane:&expression::Lane) {
        let step=2f64.powf(self.pitch as f64/12.);
        let count=(self.held+self.tail).min(((pcm.len()/2-1) as f64/step) as usize);
        let start=self.at.min(out.len());
        let mut balance=lane.cursor(start);
        for (i,dst) in out[start..].iter_mut().take(count).enumerate() {
            let pos=i as f64*step;
            let index=pos as usize*2;
            let f=pos.fract() as f32;
            let release=(1.-i.saturating_sub(self.held) as f32/self.tail.max(1) as f32).max(0.);
            let g=self.gain*release*release*((count-i) as f32/96.).min(1.);
            let channel_gain=balance(start+i);
            for c in 0..2 {
                dst[c]+=channel_gain[c]*g*(pcm[index+c]*(1.-f)+pcm[index+c+2]*f);
            }
        }
    }
}

fn accent(v:f32)->f32 {
    // Keep the accompaniment near its input layer, opening up stronger strikes.
    let x=v*127.;
    (x+(x-77.).max(0.)*0.76).min(127.)/127.
}

impl Options {
    pub fn comment(&self)->&'static str {
        if self.sfz.is_some() {"comment=APM, local SFZ via sfizz_render"}
        else {"comment=Salamander Grand Piano by Alexander Holm (CC BY 3.0), https://sfzinstruments.github.io/pianos/salamander/ (resampled, mixed)"}
    }

    pub fn render(&self,song:&Song,shift:f64,length:usize,path:&Path)->Result<()> {
        if let Some(sfz)=&self.sfz {
            output::external(sfz,path,shift,length)?;
        } else if self.sound==Sound::Lite {
            crate::samples::mix(song,shift,length,path)?;
        } else {
            self.mix(song,shift,length,path)?;
        }
        if let Some(lufs)=self.lufs { output::match_level(path,lufs)?; }
        Ok(())
    }

    pub fn check(&self)->Result<()> {
        if let Some(sfz)=&self.sfz {
            ensure!(sfz.is_file(),"Missing SFZ file {}",sfz.display());
        }
        if self.sound==Sound::Lite {
            ensure!([self.hammer,self.pedal_noise,self.resonance,self.room].iter().all(Option::is_none),
                "Acoustic controls require --sound full or another layered profile");
            return Ok(());
        }
        bank::verify(&bank::location())
    }

    fn mix(&self,song:&Song,shift:f64,length:usize,path:&Path)->Result<()> {
        let concert=self.sound==Sound::Concert;
        let dynamic=concert || self.sound==Sound::Dynamic;
        let clear=concert || self.sound==Sound::Clarity;
        let master=concert || self.sound==Sound::Master;
        let level=|p:Option<u8>,default:u8|p.unwrap_or(default) as f32/100.;
        let hammer=level(self.hammer,12);
        let noise=level(self.pedal_noise,6);
        let resonance=level(self.resonance,28);
        let room=level(self.room,if concert {12} else {0});
        let mut jobs:BTreeMap<String,Vec<Voice>>=BTreeMap::new();
        let mut next=[[f64::INFINITY;128];16];
        let expression=expression::lanes(&song.controls,shift);
        let pedals=pedal::lanes(song,length as f64/RATE as f64-shift);
        let mut layers=[0usize;16];
        for n in song.notes.iter().rev() {
            let p=&pedals[n.channel as usize];
            let (held,tail)=p.release(n,clear);
            let following=&mut next[n.channel as usize][n.midi as usize];
            let stop=held.min(*following).max(n.start);
            let retrigger=*following<held+0.08;
            *following=n.start;
            let root=((n.midi+1)/3)*3;
            let pitch=n.midi as i16-root as i16;
            let v=if dynamic {accent(n.vel)} else {n.vel};
            let v=v*(1.-0.18*p.soft(n.start));
            let velocity=(v*127.).round().clamp(1.,127.) as u8;
            let layer=bank::layer(velocity);
            layers[layer-1]+=1;
            let base=bank::name(root);
            let at=frame(n.start+shift);
            let up=frame(stop+shift);
            jobs.entry(format!("{base}v{layer}")).or_default().push(Voice{
                channel:n.channel as usize,
                at,held:up.saturating_sub(at),pitch,gain:v,
                tail:frame(if clear && retrigger {tail.min(0.075)} else {tail}),
            });
            // Explicit zero is preserved. If absent, use a neutral release speed.
            let off=n.release_velocity.unwrap_or(64) as f32/127.;
            if hammer>0. {
                jobs.entry(format!("rel{}",n.midi-20)).or_default().push(Voice{
                    channel:n.channel as usize,
                    at:frame(n.start+n.dur+shift),held:frame(0.08),tail:frame(0.12),
                    pitch:0,gain:hammer*(0.4+off)*0.10*v,
                });
            }
            if resonance>0. && root<=87 {
                let kind=if velocity<=44 {"S"} else if velocity<100 {"L"} else {"V3"};
                jobs.entry(format!("harm{kind}{base}")).or_default().push(Voice{
                    channel:n.channel as usize,
                    at:up,held:0,tail:frame(tail*1.4),pitch,
                    gain:resonance*v*0.4*(-0.85*(stop-n.start) as f32).exp(),
                });
            }
        }
        if noise>0. {
            let mut down=[false;16];
            let mut event=[0usize;2];
            let mut action=|time:f64,ch:usize,pressed:bool| {
                if down[ch]==pressed {return;}
                down[ch]=pressed;
                let i=pressed as usize;
                let slot=event[i]%2+1;
                event[i]+=1;
                let action=if pressed {"D"} else {"U"};
                jobs.entry(format!("pedal{action}{slot}")).or_default().push(Voice{
                    channel:ch,
                    at:frame(time+shift),held:frame(0.16),tail:frame(0.22),pitch:0,gain:noise*0.12,
                });
            };
            if song.controls.iter().any(|c|c.controller==64) {
                for c in &song.controls {
                    if matches!(c.controller,64|121) {action(c.time,c.channel as usize,c.controller==64 && c.value>=64);}
                }
            } else {
                for s in &song.sustain {action(s.start,0,true);action(s.end,0,false);}
            }
        }
        let mut out=vec![[0f32;2];length];
        let dir=bank::location();
        eprintln!("Salamander {:?}: {} files, velocity histogram {:?}",self.sound,jobs.len(),layers);
        for (file,voices) in jobs {
            let pcm=bank::decode(&dir,&file)?;
            for voice in voices {voice.play(&pcm,&mut out,&expression[voice.channel]);}
        }
        finish(&mut out,master,room,path)
    }
}

// Dynamic low shelf reacts to sustained bass, not to the first hammer transient.
fn finish(out:&mut [[f32;2]],master:bool,room:f32,path:&Path)->Result<()> {
    let mut low=[0f32;2];
    let mut env=0f32;
    let mut peak=0f32;
    for i in 0..out.len() {
        let mut s=out[i];
        if master {
            for c in 0..2 { low[c]+=0.028*(s[c]-low[c]); }
            let power=(low[0]*low[0]+low[1]*low[1])*0.5;
            env+=(power-env)*if power>env {0.00045} else {0.00012};
            let cut=0.42*env/(env+0.009);
            for c in 0..2 { s[c]-=low[c]*cut; }
        }
        if room>0. {
            for (delay,g) in [(997,0.56),(1469,0.33),(2311,0.19),(3671,0.11)] {
                if i>=delay {
                    for c in 0..2 { s[c]+=out[i-delay][1-c]*room*g*0.6; }
                }
            }
        }
        let fade=((out.len()-i) as f32/2205.).min(1.);
        for v in &mut s { *v*=fade; peak=peak.max(v.abs()); }
        out[i]=s;
    }
    ensure!(peak>0. && peak.is_finite(),"Silent or invalid Salamander output");
    let mut writer=hound::WavWriter::create(path,hound::WavSpec{
        channels:2,sample_rate:RATE as u32,bits_per_sample:24,sample_format:hound::SampleFormat::Int
    })?;
    // One linear gain for the whole performance; leave headroom for AAC.
    for sample in out.iter().flatten() {
        writer.write_sample((sample*(0.80*8388607./peak)).round() as i32)?;
    }
    writer.finalize()?;
    Ok(())
}
