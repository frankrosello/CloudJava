// Original two-second test tone; no third-party audio required.
const fs=require('node:fs');
const {spawnSync}=require('node:child_process');
const rate=16000,n=rate*2,b=Buffer.alloc(44+n*2);
b.write('RIFF',0);b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(rate,24);b.writeUInt32LE(rate*2,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(n*2,40);
for(let i=0;i<n;i++){const t=i/rate,f=t<1?440:660,env=Math.min(1,(i%(rate))/400,(rate-1-i%rate)/400);b.writeInt16LE(Math.round(Math.sin(2*Math.PI*f*t)*10000*env),44+i*2);}
fs.writeFileSync('audio-test.wav',b);
const ff=spawnSync(require('ffmpeg-static'),['-y','-loglevel','error','-i','audio-test.wav','-codec:a','libmp3lame','-b:a','64k','audio-test.mp3']);
if(ff.status!==0||!fs.existsSync('audio-test.mp3'))throw Error('Unable to generate MP3 test: '+String(ff.stderr||ff.error));
console.log('Generated WAV and MP3 audio tests');
