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
   super();this.audio=document.createElement("audio");this.audio.preload="auto";this.audio.playsInline=true;this.audio.setAttribute("x-puffin-playsinline","");
   this.duration=0;this.url=null;this.times=0;this.left=0;this.playing=false;this.generation=0;this.sequenceId=0;
   this.audio.addEventListener("ended",()=>{if(!this.playing)return;if(this.left===-1||this.left>0){if(this.left>0)this.left--;try{this.audio.currentTime=0;}catch(_){}this.start();}else this.finish();});
   this.audio.addEventListener("error",()=>{if(this.playing)this.fail();});
 }
 finish(){this.playing=false;clearTimeout(this.timer);this.removeUnlock?.();this.dispatchEvent(new Event("end-of-media"));}
 fail(){const g=this.generation;clearTimeout(this.timer);this.removeUnlock?.();this.timer=setTimeout(()=>{if(this.playing&&g===this.generation)this.finish();},300);}
 async setSequence(buffer){
   this.stop();const id=++this.sequenceId;this.audio.removeAttribute("src");if(this.url)URL.revokeObjectURL(this.url);this.url=null;this.duration=0;
   try{const {blob,duration}=await cachedRender(buffer);if(id!==this.sequenceId)return 0;this.duration=duration*1000;this.url=URL.createObjectURL(blob);this.audio.src=this.url;}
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
 loop(n){this.times=Number(n)||0;this.left=this.times;this.audio.loop=this.times===-1;}
 stop(){this.playing=false;this.generation++;clearTimeout(this.timer);this.removeUnlock?.();try{this.audio.pause();}catch(e){}}
 seek(pos){try{this.audio.currentTime=Math.max(0,Number(pos)||0)/1000;}catch(e){}}
 async getPosition(){return (this.audio.currentTime||0)*1000;}
 get volume(){return this.audio.volume;}
 set volume(v){try{this.audio.volume=Math.min(1,Math.max(0,Number(v)||0));}catch(e){}}
 shortEvent(){}
 close(){this.sequenceId++;this.stop();this.audio.removeAttribute("src");if(this.url)URL.revokeObjectURL(this.url);this.url=null;}
}
