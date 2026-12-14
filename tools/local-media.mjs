// Local FFmpeg boundary for song tools; no video output or network input.
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

const extensions=new Set(['.mp3','.wav','.m4a','.aac','.flac','.ogg','.opus','.mp4','.mov','.webm','.mkv']);
const demuxers='aac,flac,matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,mp3,ogg,wav';

export function checkMediaPath(input){
  if(typeof input!=='string'||!extensions.has(path.extname(input).toLowerCase())){
    throw Error('Expected a local MP3, WAV, M4A, AAC, FLAC, OGG, Opus, MP4, MOV, WebM or MKV file');
  }
  const file=path.resolve(input);
  if(!fs.statSync(file,{throwIfNoEntry:false})?.isFile())throw Error('Media file not found: '+file);
  return file;
}

export function extractAudio(input,{offset=0,seconds,channels=2,sampleRate=22050,output=null}={}){
  const file=checkMediaPath(input);
  if(!Number.isFinite(offset)||offset<0||!Number.isFinite(seconds)||seconds<=0||seconds>600
    ||![1,2].includes(channels)||!Number.isInteger(sampleRate)||sampleRate<8000||sampleRate>48000){
    throw Error('Invalid audio extraction range or sample format');
  }
  const out=output===null?null:path.resolve(output);
  if(out!==null&&(path.extname(out).toLowerCase()!=='.wav'||fs.existsSync(out))){
    throw Error('Audio extraction needs a new WAV output path');
  }
  const proc=spawnSync('ffmpeg',['-nostdin','-hide_banner','-v','error','-n','-protocol_whitelist','file,pipe',
    '-format_whitelist',demuxers,'-ss',offset.toFixed(6),'-i',file,'-t',seconds.toFixed(6),
    '-map','0:a:0','-vn','-sn','-dn','-ac',String(channels),'-ar',String(sampleRate),
    ...(out===null?['-c:a','pcm_f32le','-f','f32le','pipe:1']:['-c:a','pcm_s16le','-f','wav',out])],
    {timeout:180000,maxBuffer:Math.ceil(seconds*sampleRate*channels*4+1048576),windowsHide:true});
  if(proc.error?.code==='ENOENT')throw Error('FFmpeg is required for command-line media decoding');
  if(proc.error)throw proc.error;
  if(proc.status!==0){
    const detail=proc.stderr?.toString().trim()??'';
    if(/matches no streams|does not contain any stream/i.test(detail))throw Error('This file has no audio track to transcribe');
    throw Error('Could not decode the media audio'+(detail?': '+detail.slice(0,500):''));
  }
  // Size check is for WAV written by this process; FFmpeg emits a header even for no samples.
  if(out===null){
    if(!proc.stdout?.length)throw Error('No audio samples in the selected time range');
    return proc.stdout;
  }
  if(fs.statSync(out).size<=78)throw Error('No audio samples in the selected time range');
  return out;
}
