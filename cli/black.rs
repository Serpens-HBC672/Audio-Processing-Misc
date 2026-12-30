//! Explicit opt-in Black MIDI renderer. No model, reduction or standard roll stages.
mod audio;
mod header;
mod midi;

use anyhow::{ensure, Context, Result};
use std::{fs, io::Write, path::PathBuf, process::{Command, Stdio}};

#[derive(clap::Args)]
pub struct Options {
    input: PathBuf,
    #[arg(short, long, default_value = "black-midi.mp4")]
    output: PathBuf,
    /// Visible pitches, centered on middle C unless --first is supplied. 88 starts at A0.
    #[arg(long, default_value_t = 128, value_parser = clap::value_parser!(u8).range(1..=128))]
    keys: u8,
    #[arg(long)]
    first: Option<u8>,
    /// Comma-separated RRGGBB overrides, in active track/channel order.
    #[arg(long, value_delimiter = ',', value_parser = parse_rgb)]
    palette: Vec<u32>,
    /// Travel time to the keyboard, in milliseconds. Does not change tempo.
    #[arg(long, default_value_t = 750, value_parser = clap::value_parser!(u64).range(100..=10000))]
    fall_ms: u64,
    #[arg(long)]
    title: Option<String>,
    #[arg(long)]
    artist: Option<String>,
    /// Hide the title, progress and live counters.
    #[arg(long)]
    no_header: bool,
    #[arg(long, value_enum, default_value = "h264")]
    codec: Codec,
    #[arg(long, value_parser = clap::value_parser!(u8).range(0..=51))]
    crf: Option<u8>,
    /// Optional video rate ceiling in megabits per second.
    #[arg(long, value_parser = clap::value_parser!(u32).range(1..=500))]
    max_mbps: Option<u32>,
    /// Export a preview starting this many seconds into the output timeline.
    #[arg(long, default_value_t = 0, value_parser = clap::value_parser!(u64).range(0..=910))]
    start: u64,
    #[arg(long, value_parser = clap::value_parser!(u64).range(1..=911))]
    seconds: Option<u64>,
}

#[derive(Clone, Copy, clap::ValueEnum)]
enum Codec { H264, Hevc }

impl Options {
    fn title(&self) -> String {
        self.title.clone().unwrap_or_else(|| self.input.file_stem().unwrap_or_default().to_string_lossy().into_owned())
    }
}

fn schedule(notes: &mut [midi::Note], lead: u64) {
    for n in notes {
        n.start += lead;
        n.end += lead;
    }
}

fn parse_rgb(s: &str) -> Result<u32,String> {
    let s = s.trim_start_matches('#');
    if s.len()!=6 || !s.bytes().all(|x| x.is_ascii_hexdigit()) { return Err("Expected RRGGBB".into()); }
    u32::from_str_radix(s,16).map_err(|e| e.to_string())
}

fn tint(a:u32,b:u32,p:u32) -> u32 {
    let mut result=0;
    for shift in [0,8,16] {
        result |= ((((a>>shift)&255)*(100-p)+((b>>shift)&255)*p)/100)<<shift;
    }
    result
}

// Piano From Above's default hue order, then evenly interleaved extra hues.
// Never choose random colors: the same track must stay recognizable on reruns.
fn rgb(i:usize) -> u32 {
    let j = match i%16 { 2=>4,4=>2,n=>n };
    let h = ((((10+7*j)%16)*360/16 + (i/16)*11)%360) as u32;
    let x=51+(204*(60-(h%120).abs_diff(60))+30)/60;
    let (r,g,b)=match h/60 {
        0=>(255,x,51),1=>(x,255,51),2=>(51,255,x),
        3=>(51,x,255),4=>(x,51,255),_=>(255,51,x)
    };
    r<<16 | g<<8 | b
}

const W:usize=1920;
const H:usize=1080;
const RAIL:usize=910;
const SECOND:u64=1_000_000;
type Frame = [[u8;4]];
fn rect(buf:&mut Frame,x:usize,y:usize,w:usize,h:usize,c:u32) {
    for row in y..(y+h).min(H) {
        buf[row*W+x..row*W+(x+w).min(W)].fill(c.to_le_bytes());
    }
}

#[derive(Clone,Copy,Default)]
struct Key { x:usize, w:usize, sharp:bool }
fn sharp(p:usize)->bool { matches!(p%12,1|3|6|8|10) }

fn layout(first:usize,end:usize) -> [Key;128] {
    let mut keys=[Key::default();128];
    let whites=(first..end).filter(|&p| !sharp(p)).count();
    let margin=0.36;
    let left=if sharp(first) {margin} else {0.};
    let right=if sharp(end-1) {margin} else {0.};
    let unit=W as f64/(whites as f64+left+right);
    let mut cursor=left;
    for (p,k) in keys.iter_mut().enumerate().take(end).skip(first) {
        let dark=sharp(p);
        let (from,to)=if dark {(cursor-margin,cursor+margin)} else {(cursor,cursor+1.)};
        let x=(from*unit).round() as usize;
        *k=Key{x,w:(to*unit).round() as usize-x,sharp:dark};
        if !dark {cursor+=1.;}
    }
    keys
}

fn draw_keyboard(buf:&mut Frame,keys:&[Key],lit:&[Option<u32>]) {
    for dark in [false,true] {
        for (k,c) in keys.iter().zip(lit) {
            if k.w==0 || k.sharp!=dark {continue;}
            let (h,base)=if dark {(101,0x171b2b)} else {(H-RAIL,0xdfe6f0)};
            let fill=c.unwrap_or(base);
            rect(buf,k.x,RAIL,k.w,h,0x060917);
            rect(buf,k.x+1,RAIL+3,k.w-2,h-9,tint(fill,0,24));
            rect(buf,k.x+2,RAIL+4,k.w-4,h-14,fill);
            rect(buf,k.x+2,RAIL+4,k.w-4,4,tint(fill,0xffffff,30));
        }
    }
    rect(buf,0,RAIL-2,W,2,0xe8b95b);
}

pub fn render(opts:Options)->Result<()> {
    let first=opts.first.unwrap_or(match opts.keys { 88=>21, n=>(60u8.saturating_sub(n/2)).min(128-n) }) as usize;
    let end=first+opts.keys as usize;
    ensure!(end<=128,"Keyboard outside 0..127");
    let (mut notes,us)=midi::read(&fs::read(&opts.input)?)?;
    ensure!(us<=900*SECOND,"Black MIDI mode supports up to 15 minutes");
    let lead = opts.fall_ms * 1000;
    schedule(&mut notes,lead);
    let duration=us+lead+SECOND;
    let begin=opts.start*SECOND;
    ensure!(begin<duration,"Preview starts after the end");
    let length=(duration-begin).min(opts.seconds.unwrap_or(911)*SECOND);
    let count=(length*60).div_ceil(SECOND);
    let top=if opts.no_header {0} else {header::HEIGHT};
    let travel=(RAIL-top) as u64;
    let keys=layout(first,end);
    let mut base=vec![[0u8;4];W*H];
    for y in 0..RAIL {
        rect(&mut base,0,y,W,1,tint(0x060916,0x18233b,(y*y*100/(RAIL*RAIL)) as u32));
    }
    for p in first..end {
        if !sharp(p) {
            rect(&mut base,keys[p].x,0,1,RAIL,if p%12==0 {0x34445d} else {0x192337});
        }
    }
    let colors:Vec<_>=(0..=notes.iter().map(|n|n.group).max().unwrap()).map(|i|{
        let c=opts.palette.get(i).copied().unwrap_or_else(||rgb(i));
        [c,tint(c,0xffffff,38),tint(c,0,32)]
    }).collect();
    let tmp=tempfile::tempdir()?;
    let wav=tmp.path().join("stereo.wav");
    let header = if opts.no_header { None } else { Some(header::Header::new(&opts,tmp.path(),notes.len())?) };
    println!("first strike {} us, travel {} ms",notes[0].start,opts.fall_ms);
    audio::mix(&notes,duration,&wav)?;
    let mut encoder=Command::new("ffmpeg");
    let (codec,crf)=match opts.codec {
        Codec::H264=>("libx264",21),
        Codec::Hevc=>("libx265",24),
    };
    encoder.args(["-v","error","-n","-f","rawvideo","-pix_fmt",
        "bgr0","-s","1920x1080","-r","60",
        "-i","pipe:0","-ss"]).arg(opts.start.to_string()).arg("-i").arg(wav)
        .arg("-t").arg(format!("{:.6}",length as f64/SECOND as f64))
        .args(["-c:v",codec,"-preset",if matches!(opts.codec,Codec::H264) {"slow"} else {"medium"},"-crf"])
        .arg(opts.crf.unwrap_or(crf).to_string()).args(["-metadata",&format!("title={}",opts.title())]);
    if let Some(a)=&opts.artist { encoder.arg("-metadata").arg(format!("artist={a}")); }
    if matches!(opts.codec,Codec::Hevc) { encoder.args(["-tag:v","hvc1"]); }
    if let Some(rate)=opts.max_mbps {
        encoder.arg("-maxrate").arg(format!("{rate}M")).arg("-bufsize").arg(format!("{}M",rate*2));
    }
    let mut child=encoder.args(["-pix_fmt","yuv420p","-c:a","aac","-b:a","224k","-movflags","+faststart","-f","mp4"])
        .arg(&opts.output).stdin(Stdio::piped()).spawn().context("Start FFmpeg")?;
    let mut frame=base.clone();
    let mut visible:Vec<&midi::Note>=Vec::new();
    let mut drawn=0;
    let mut next=0;
    let (mut played,mut earlier)=(0,0);
    let result=(|| -> Result<()> {
        let mut pipe=child.stdin.take().unwrap();
        for f in 0..count {
            let now=begin+f*SECOND/60;
            let horizon=now+lead;
            while played<notes.len() && notes[played].start<=now { played+=1; }
            while earlier<played && notes[earlier].start+SECOND<=now { earlier+=1; }
            frame.copy_from_slice(&base);
            visible.retain(|n|n.end+50_000>now);
            while next<notes.len() && notes[next].start<=horizon {
                let n=&notes[next];
                if n.end+50_000>now && keys[n.pitch as usize].w>0 { visible.push(n); drawn+=1; }
                next+=1;
            }
            let mut lit=[None;128];
            let mut strength=[0;128];
            for &n in &visible {
                let p=n.pitch as usize;
                let k=keys[p];
                let [c,light,edge]=colors[n.group];
                if n.start<=now && n.vel>=strength[p] {
                    lit[p]=Some(c);
                    strength[p]=n.vel;
                }
                if n.end<=now {continue;}
                let bottom=(top+((horizon-n.start)*travel/lead) as usize+1).min(RAIL);
                let y=(top+(horizon.saturating_sub(n.end)*travel/lead) as usize).min(bottom.saturating_sub(2));
                let h=bottom-y;
                rect(&mut frame,k.x+1,y,k.w-2,h,edge);
                rect(&mut frame,k.x+2,y,k.w-4,h,c);
                if h>=5 {
                    rect(&mut frame,k.x+2,y,k.w-4,2,light);
                    rect(&mut frame,k.x+2,y,2,h,light);
                }
            }
            draw_keyboard(&mut frame,&keys,&lit);
            if let Some(h)=&header {
                let progress=now.saturating_sub(lead).min(us)*W as u64/us.max(1);
                h.draw(&mut frame,played,played-earlier,progress as usize);
            }
            pipe.write_all(frame.as_flattened())?;
        }
        Ok(())
    })();
    let status=child.wait()?;
    result?;
    ensure!(status.success(),"Encoder failed: {status}");
    println!("drawn={drawn} frames={count} keys={}",opts.keys);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn schedule_preserves_spacing_and_lengths() {
        let mut notes=[midi::Note{start:0,end:2717,..Default::default()},midi::Note{start:129123456,end:129124000,..Default::default()}];
        schedule(&mut notes,750000);
        assert_eq!((notes[0].start,notes[0].end,notes[1].start),(750000,752717,129873456));
        assert_eq!(header::grouped(3141592),"3,141,592");
    }
    #[test]
    fn keyboard_bounds() {
        for first in 0..128 {
            for end in first+1..=128 {
                let k=layout(first,end);
                assert!(k[first..end].iter().all(|k|k.w>=5 && k.x+k.w<=W));
            }
        }
    }
    #[test]
    fn palette_is_stable() {
        assert_eq!(rgb(0),0x3366ff);
        assert_eq!((0..28).map(rgb).collect::<std::collections::BTreeSet<_>>().len(),28);
        assert_eq!(parse_rgb("#33aaff").unwrap(),0x33aaff);
    }
}
