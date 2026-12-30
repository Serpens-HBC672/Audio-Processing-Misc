//! Explicit opt-in Black MIDI renderer. No model, reduction or standard roll stages.
mod audio;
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
const LEAD:u64=2_000_000;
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
    let (notes,us)=midi::read(&fs::read(&opts.input)?)?;
    ensure!(us<=900*SECOND,"Black MIDI mode supports up to 15 minutes");
    let duration=us+LEAD+SECOND;
    let count=(duration*60).div_ceil(SECOND);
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
    audio::mix(&notes,duration,&wav)?;
    let mut child=Command::new("ffmpeg").args(["-v","error","-n","-f","rawvideo","-pix_fmt",
        "bgr0","-s","1920x1080","-r","60",
        "-i","pipe:0","-i"]).arg(wav).args(["-c:v","libx264","-preset","veryfast","-crf","17",
        "-pix_fmt","yuv420p","-c:a","aac","-b:a","256k","-movflags","+faststart","-f","mp4"])
        .arg(&opts.output).stdin(Stdio::piped()).spawn().context("Start FFmpeg")?;
    let mut frame=base.clone();
    let mut visible:Vec<&midi::Note>=Vec::new();
    let mut drawn=0;
    let mut next=0;
    let result=(|| -> Result<()> {
        let mut pipe=child.stdin.take().unwrap();
        for f in 0..count {
            let now=f*SECOND/60;
            frame.copy_from_slice(&base);
            visible.retain(|n|n.end+LEAD+50_000>now);
            while next<notes.len() && notes[next].start<=now {
                let n=&notes[next];
                if keys[n.pitch as usize].w>0 { visible.push(n); drawn+=1; }
                next+=1;
            }
            let mut lit=[None;128];
            let mut strength=[0;128];
            for &n in &visible {
                let p=n.pitch as usize;
                let k=keys[p];
                let [c,light,edge]=colors[n.group];
                if n.start+LEAD<=now && n.vel>=strength[p] {
                    lit[p]=Some(c);
                    strength[p]=n.vel;
                }
                if n.end+LEAD<=now {continue;}
                let bottom=(((now-n.start)*RAIL as u64/LEAD) as usize+1).min(RAIL);
                let y=((now.saturating_sub(n.end)*RAIL as u64/LEAD) as usize).min(bottom.saturating_sub(2));
                let h=bottom-y;
                rect(&mut frame,k.x+1,y,k.w-2,h,edge);
                rect(&mut frame,k.x+2,y,k.w-4,h,c);
                if h>=5 {
                    rect(&mut frame,k.x+2,y,k.w-4,2,light);
                    rect(&mut frame,k.x+2,y,2,h,light);
                }
            }
            draw_keyboard(&mut frame,&keys,&lit);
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
