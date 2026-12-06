// Bounded software SMF synthesizer for browsers without Web Audio.
// Renders mono 16-bit PCM WAV; does not require AudioContext or AudioWorklet.
const RATE=22050, LIMIT=180, MAX_EVENTS=100000, MAX_NOTES=16000;
export function renderMidi(buffer){
 const a=new Uint8Array(buffer), v=new DataView(a.buffer,a.byteOffset,a.byteLength);
 let p=0,order=0;const events=[];
 const check=(n,end=a.length)=>{if(p+n>end)throw Error("Truncated MIDI");};
 const u8=(end)=>{check(1,end);return a[p++];};
 const u16=()=>{check(2);const x=v.getUint16(p);p+=2;return x;};
 const u32=()=>{check(4);const x=v.getUint32(p);p+=4;return x;};
 const tag=()=>{check(4);let x=String.fromCharCode(...a.subarray(p,p+4));p+=4;return x;};
 const vlq=end=>{let x=0;for(let i=0;i<4;i++){const b=u8(end);x=x*128+(b&127);if(!(b&128))return x;}throw Error("Invalid MIDI VLQ");};
 if(tag()!=="MThd")throw Error("Not standard MIDI");
 const len=u32(),base=p;if(len<6||base+len>a.length)throw Error("Invalid MIDI header");
 const format=u16(),tracks=u16(),division=u16();if(format>1||!division||division&32768||tracks>128)throw Error("Unsupported MIDI format");
 p=base+len;
 for(let t=0;t<tracks;t++){
   if(tag()!=="MTrk")throw Error("Invalid MIDI track");
   const size=u32(),end=p+size;if(end>a.length)throw Error("Truncated MIDI track");
   let tick=0,running=0;
   while(p<end){
     tick+=vlq(end);let status=u8(end);
     if(status<128){if(!running)throw Error("Invalid running status");p--;status=running;}
     if(status===255){const type=u8(end),n=vlq(end);check(n,end);if(type===81&&n===3)events.push({tick,order:order++,tempo:a[p]*65536+a[p+1]*256+a[p+2]});p+=n;if(type===47)break;}
     else if(status===240||status===247){running=0;const n=vlq(end);check(n,end);p+=n;}
     else if(status<240){running=status;const kind=status>>4,ch=status&15,x=u8(end),y=kind===12||kind===13?0:u8(end);if(x>127||y>127)throw Error("Invalid MIDI data");if([8,9,11,12].includes(kind))events.push({tick,order:order++,kind,ch,x,y});}
     else throw Error("Unsupported system event");
     if(events.length>MAX_EVENTS)throw Error("MIDI event limit");
   }p=end;
 }
 events.sort((a,b)=>a.tick-b.tick||a.order-b.order);
 const channels=Array.from({length:16},()=>({program:0,volume:100,expression:127,sustain:false,active:new Map(),held:[]}));
 const notes=[];let tick=0,seconds=0,tempo=500000;
 function finish(n,end){if(notes.length>=MAX_NOTES)throw Error("MIDI note limit");n.end=Math.max(n.start+.015,Math.min(LIMIT,end));notes.push(n);}
 function release(c,key,time){const q=c.active.get(key);if(!q?.length)return;const n=q.shift();if(!q.length)c.active.delete(key);if(c.sustain)c.held.push(n);else finish(n,time);}
 for(const e of events){
   seconds+=(e.tick-tick)*tempo/(division*1000000);tick=e.tick;if(seconds>LIMIT)break;
   if(e.tempo!==undefined){if(e.tempo>0)tempo=e.tempo;continue;}
   const c=channels[e.ch];
   if(e.kind===12)c.program=e.x;
   else if(e.kind===9&&e.y){const q=c.active.get(e.x)||[];q.push({start:seconds,key:e.x,velocity:e.y/127*c.volume/127*c.expression/127,program:c.program,drum:e.ch===9});c.active.set(e.x,q);}
   else if(e.kind===8||e.kind===9)release(c,e.x,seconds);
   else if(e.kind===11){
     if(e.x===7)c.volume=e.y;
     if(e.x===11)c.expression=e.y;
     if(e.x===64){c.sustain=e.y>=64;if(!c.sustain){for(const n of c.held)finish(n,seconds);c.held=[];}}
     if(e.x===120||e.x===123){for(const q of c.active.values())for(const n of q)finish(n,seconds);c.active.clear();for(const n of c.held)finish(n,seconds);c.held=[];}
   }
 }
 for(const c of channels){for(const q of c.active.values())for(const n of q)finish(n,Math.min(LIMIT,seconds+.2));for(const n of c.held)finish(n,Math.min(LIMIT,seconds+.2));}
 const duration=Math.min(LIMIT+.15,Math.max(.1,...notes.map(n=>n.end+.12)));
 const count=Math.ceil(duration*RATE),mix=new Float32Array(count);
 let budget=RATE*LIMIT*20,seed=12345;
 for(const n of notes){
   const start=Math.floor(n.start*RATE),end=Math.min(count,Math.ceil((n.end+.10)*RATE)),freq=440*Math.pow(2,(n.key-69)/12),step=2*Math.PI*freq/RATE;
   if((budget-=end-start)<0)throw Error("MIDI synthesis complexity limit");
   const group=Math.floor(n.program/8);let phase=0;
   for(let i=start;i<end;i++){
     const t=(i-start)/RATE,remaining=n.end-i/RATE;
     let env=Math.min(1,t/.008)*Math.max(0,Math.min(1,(remaining+.10)/.10));
     let wave;
     if(n.drum){seed=(Math.imul(seed,1664525)+1013904223)>>>0;wave=(seed/2147483648-1)*.65+Math.sin(phase)*.35;env*=Math.exp(-t*(n.key<40?19:35));}
     else if(group===0||group===1||group===3){wave=Math.sin(phase)+.28*Math.sin(phase*2)+.13*Math.sin(phase*3);env*=.30+.70*Math.exp(-t*2.2);}
     else if(group===6||group===7||group===8){wave=Math.sin(phase)+.22*Math.sin(phase*3);}
     else{wave=Math.sin(phase)+.34*Math.sin(phase*2)+.12*Math.sin(phase*3);}
     mix[i]+=wave*env*n.velocity*.24;phase+=step;
   }
 }
 let peak=1;for(let i=0;i<count;i++)peak=Math.max(peak,Math.abs(mix[i]));
 const wav=new ArrayBuffer(44+count*2),d=new DataView(wav);
 const str=(off,s)=>{for(let i=0;i<s.length;i++)d.setUint8(off+i,s.charCodeAt(i));};
 str(0,"RIFF");d.setUint32(4,36+count*2,true);str(8,"WAVE");str(12,"fmt ");d.setUint32(16,16,true);d.setUint16(20,1,true);d.setUint16(22,1,true);d.setUint32(24,RATE,true);d.setUint32(28,RATE*2,true);d.setUint16(32,2,true);d.setUint16(34,16,true);str(36,"data");d.setUint32(40,count*2,true);
 for(let i=0;i<count;i++)d.setInt16(44+i*2,Math.round(mix[i]/peak*32767),true);
 return {wav,duration:count/RATE};
}
export class NativeMidiPlayer extends EventTarget{
 constructor(){
   super();this.audio=document.createElement("audio");this.audio.preload="auto";this.audio.playsInline=true;this.audio.setAttribute("x-puffin-playsinline","");
   this.duration=0;this.url=null;this.times=0;this.left=0;this.playing=false;this.generation=0;
   this.audio.addEventListener("ended",()=>{if(!this.playing)return;if(this.left===-1||this.left>0){if(this.left>0)this.left--;this.start();}else this.finish();});
   this.audio.addEventListener("error",()=>{if(this.playing)this.fail();});
 }
 finish(){this.playing=false;clearTimeout(this.timer);this.removeUnlock?.();this.dispatchEvent(new Event("end-of-media"));}
 fail(){const g=this.generation;clearTimeout(this.timer);this.removeUnlock?.();this.timer=setTimeout(()=>{if(this.playing&&g===this.generation)this.finish();},300);}
 async setSequence(buffer){
   this.stop();if(this.url)URL.revokeObjectURL(this.url);this.url=null;this.duration=0;
   try{const {wav,duration}=renderMidi(buffer);this.duration=duration*1000;this.url=URL.createObjectURL(new Blob([wav],{type:"audio/wav"}));this.audio.src=this.url;}
   catch(e){console.warn("MIDI render failed",e);}
   return this.duration;
 }
 start(){
   const g=this.generation;clearTimeout(this.timer);if(!this.url){this.fail();return;}
   let promise;try{promise=this.audio.play();}catch(e){this.fail();return;}
   Promise.resolve(promise).catch(e=>{
     if(!this.playing||g!==this.generation)return;
     if(e?.name!=="NotAllowedError"){this.fail();return;}
     this.removeUnlock?.();
     const events=["keydown","pointerdown","touchend","click"];
     const retry=()=>{this.removeUnlock?.();if(this.playing&&g===this.generation)this.start();};
     this.removeUnlock=()=>{for(const k of events)document.removeEventListener(k,retry,true);this.removeUnlock=null;};
     for(const k of events)document.addEventListener(k,retry,true);
   });
 }
 play(){this.playing=true;this.left=this.times;this.generation++;this.start();}
 loop(n){this.times=Number(n)||0;this.left=this.times;}
 stop(){this.playing=false;this.generation++;clearTimeout(this.timer);this.removeUnlock?.();try{this.audio.pause();}catch(e){}}
 seek(pos){try{this.audio.currentTime=Math.max(0,Number(pos)||0)/1000;}catch(e){}}
 async getPosition(){return (this.audio.currentTime||0)*1000;}
 get volume(){return this.audio.volume;}
 set volume(v){try{this.audio.volume=Math.min(1,Math.max(0,Number(v)||0));}catch(e){}}
 shortEvent(){}
 close(){this.stop();this.audio.removeAttribute("src");if(this.url)URL.revokeObjectURL(this.url);this.url=null;}
}
