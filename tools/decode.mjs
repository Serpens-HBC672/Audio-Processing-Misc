import {extractAudio} from './local-media.mjs';
const [input,output,seconds] = process.argv.slice(2);
extractAudio(input,{output,seconds:Number(seconds),sampleRate:44100});
