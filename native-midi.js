import {transcode} from "./transcode.js";
import {audioLog,watchAudio,onKeypad,attachAudio} from "./audio-diagnostics.js";
import {renderMidi} from "./midi-synth.js";
// Cache exact MIDI bytes (collision-checked) and bounded rendered audio blobs.
const cache=[], inflight=new Map();let cacheBytes=0,worker=null,nextId=0;const pending=new Map();
const MAX_CACHE=12*1024*1024;
function keyFor(bytes){let hash=2166136261;for(const b of bytes)hash=Math.imul(hash^b,16777619);return bytes.length+":"+(hash>>>0);}
function equal(a,b){return a.length===b.length&&a.every((v,i)=>v===b[i]);}
function resetWorker(error){if(worker)worker.terminate();worker=null;for(const p of pending.values()){clearTimeout(p.timer);p.reject(error);}pending.clear();}
function renderOffThread(buffer){
 if(typeof Worker==="undefined")return Promise.resolve().then(()=>renderMidi(buffer));
 return new Promise((resolve,reject)=>{
   try{
     if(!worker){
       worker=new Worker(new URL("./midi-render-worker.js",import.meta.url),{type:"module"});
       worker.onmessage=({data})=>{const p=pending.get(data.id);if(!p)return;pending.delete(data.id);clearTimeout(p.timer);data.error?p.reject(Error(data.error)):p.resolve(data);};
       worker.onerror=()=>resetWorker(Error("MIDI worker failed"));
     }
     const id=++nextId,copy=buffer.slice(0);
     const timer=setTimeout(()=>resetWorker(Error("MIDI render timeout")),20000);
     pending.set(id,{resolve,reject,timer});worker.postMessage({id,buffer:copy,rate:16000},[copy]);
   }catch(e){resetWorker(e);reject(e);}
 });
}
async function cachedRender(buffer){
 const bytes=new Uint8Array(buffer),key=keyFor(bytes);
 const idx=cache.findIndex(x=>x.key===key&&equal(x.bytes,bytes));
 if(idx>=0){const hit=cache.splice(idx,1)[0];cache.push(hit);return hit;}
 const running=inflight.get(key);if(running&&equal(running.bytes,bytes))return running.promise;
 const saved=bytes.slice();
 const promise=renderOffThread(buffer).then(({wav,duration})=>{
   const entry={key,bytes:saved,blob:new Blob([wav],{type:"audio/wav"}),duration,size:saved.byteLength+wav.byteLength};
   if(entry.size<=MAX_CACHE){while(cache.length&&(cacheBytes+entry.size>MAX_CACHE||cache.length>=12)){cacheBytes-=cache.shift().size;}cache.push(entry);cacheBytes+=entry.size;}
   return entry;
 }).finally(()=>{if(inflight.get(key)?.promise===promise)inflight.delete(key);});
 inflight.set(key,{bytes:saved,promise});return promise;
}
export class NativeMidiPlayer extends EventTarget{
 constructor(){
   super();this.audio=attachAudio(document.createElement("audio"));watchAudio(this.audio,"MIDI");this.audio.preload="auto";this.audio.playsInline=true;this.audio.setAttribute("x-puffin-playsinline","");
   this.duration=0;this.url=null;this.times=0;this.left=0;this.playing=false;this.generation=0;this.sequenceId=0;
   this.audio.addEventListener("ended",()=>{if(!this.playing)return;if(this.left===-1||this.left>0){if(this.left>0)this.left--;try{this.audio.currentTime=0;}catch(_){}this.start();}else this.finish();});
   this.audio.addEventListener("error",()=>{if(this.playing)this.tryAlternative();});
 }
 finish(){this.playing=false;clearTimeout(this.timer);this.removeUnlock?.();this.dispatchEvent(new Event("end-of-media"));}
 fail(){const g=this.generation;clearTimeout(this.timer);this.removeUnlock?.();this.timer=setTimeout(()=>{if(this.playing&&g===this.generation)this.finish();},300);}
 async setSequence(buffer){
   this.stop();const id=++this.sequenceId;this.audio.removeAttribute("src");if(this.url)URL.revokeObjectURL(this.url);this.url=null;this.wavBlob=null;this.alternative=false;this.duration=0;
   try{const {blob,duration}=await cachedRender(buffer);if(id!==this.sequenceId)return 0;this.duration=duration*1000;this.wavBlob=blob;this.alternative=false;this.url=URL.createObjectURL(blob);this.audio.src=this.url;audioLog("MIDI WAV ready "+Math.round(duration)+"s");}
   catch(e){audioLog("MIDI render failed: "+e);console.warn("MIDI render failed",e);}
   return this.duration;
 }
 async tryAlternative(){
   if(this.alternative||!this.wavBlob){this.fail();return;}
   this.alternative=true;const g=this.generation;audioLog("MIDI WAV rejected; trying AAC/MP4");
   let timer;
   try{
     const data=await Promise.race([this.wavBlob.arrayBuffer().then(transcode),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("conversion timeout")),12000);})]);
     if(g!==this.generation||!this.playing)return;
     if(!data)throw Error("conversion returned no audio");
     const old=this.url;this.url=URL.createObjectURL(new Blob([data],{type:"audio/mp4"}));this.audio.src=this.url;if(old)URL.revokeObjectURL(old);
     audioLog("MIDI MP4 fallback loaded");this.start();
   }catch(e){audioLog("MIDI conversion failed: "+e);if(g===this.generation)this.fail();}finally{clearTimeout(timer);}
 }
 start(){
   const g=this.generation;clearTimeout(this.timer);if(!this.url){this.fail();return;}
   let promise;try{promise=this.audio.play();}catch(e){this.fail();return;}
   Promise.resolve(promise).catch(e=>{
     if(!this.playing||g!==this.generation)return;
     audioLog("MIDI play rejected: "+e);if(e?.name!=="NotAllowedError"){this.tryAlternative();return;}
     this.removeUnlock?.();
     this.removeUnlock=onKeypad(()=>{this.removeUnlock=null;if(this.playing&&g===this.generation)this.start();});
   });
 }
 play(){this.playing=true;this.left=this.times;this.generation++;this.start();}
 loop(n){this.times=Number(n)||0;this.left=this.times;this.audio.loop=this.times===-1;}
 stop(){this.playing=false;this.generation++;clearTimeout(this.timer);this.removeUnlock?.();try{this.audio.pause();}catch(e){}}
 seek(pos){try{this.audio.currentTime=Math.max(0,Number(pos)||0)/1000;}catch(e){}}
 async getPosition(){return (this.audio.currentTime||0)*1000;}
 get volume(){return this.audio.volume;}
 set volume(v){try{this.audio.volume=Math.min(1,Math.max(0,Number(v)||0));}catch(e){}}
 shortEvent(){}
 close(){this.sequenceId++;this.stop();this.audio.removeAttribute("src");if(this.url)URL.revokeObjectURL(this.url);this.url=null;this.wavBlob=null;this.audio.remove();}
}
