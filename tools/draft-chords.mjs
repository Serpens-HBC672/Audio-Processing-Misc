import fs from 'node:fs';
import vm from 'node:vm';
import {execFileSync} from 'node:child_process';
import {parseArgs} from 'node:util';
import {draftChords} from '../src/chord-draft.mjs';
const {positionals:[input,out,...rest],values:v}=parseArgs({allowPositionals:true,options:{
  bpm:{type:'string'}, meter:{type:'string',default:'4'}, bars:{type:'string'}, 'audio-offset':{type:'string',default:'0'}
}});
const bpm=Number(v.bpm), beatsPerBar=Number(v.meter), bars=Number(v.bars), offset=Number(v['audio-offset']);
if(!/\.(wav|mp3)$/i.test(input??'')||!out||rest.length||!(bpm>=45&&bpm<=160)||![3,4].includes(beatsPerBar)
  ||!Number.isInteger(bars)||bars<1||bars>256||!v['audio-offset'].trim()||!Number.isFinite(offset)||offset<0){
  throw Error('Usage: node tools/draft-chords.mjs song.wav draft.json --bpm 96 --meter 4 --bars 8 [--audio-offset 0]');
}
const gridSec=bars*beatsPerBar*60/bpm;
if(gridSec>600)throw Error('Grid must be at most 600 seconds; analyze a shorter excerpt');
if(fs.existsSync(out))throw Error('Output already exists: '+out);
const raw=execFileSync('ffmpeg',['-nostdin','-v','error','-ss',String(offset),'-i',input,'-t',gridSec.toFixed(6),
  '-map','0:a:0','-ac','1','-ar','11025','-f','f32le','pipe:1'],{timeout:180000,maxBuffer:Math.ceil(gridSec*44100+65536)});
const pcm=new Float32Array(raw.length/4);
for(let i=0;i<pcm.length;i++)pcm[i]=raw.readFloatLE(i*4);
const html=fs.readFileSync(new URL('../index_optimized_v6.html',import.meta.url),'utf8').replace(/\r\n/g,'\n');
const worker=html.match(/const WORKER_SRC = `\n([\s\S]*?)\n`;/)?.[1];
if(!worker)throw Error('Bundled FFT worker not found');
const fft=vm.runInNewContext(worker+'\nfft',{postMessage(){}});
const review=draftChords(pcm,{bpm,beatsPerBar,bars},fft);
const chart={bpm,beatsPerBar,reviewed:false,bars:review.map(x=>x.suggested??'N.C.'),audioOffsetSeconds:offset,review};
fs.writeFileSync(out,JSON.stringify(chart,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({bars,flagged:review.filter(x=>x.flags.length).length,output:out}));
