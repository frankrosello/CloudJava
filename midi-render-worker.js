import {renderMidi} from "./midi-synth.js";
self.onmessage=({data})=>{try{const result=renderMidi(data.buffer,data.rate);self.postMessage({id:data.id,...result},[result.wav]);}catch(e){self.postMessage({id:data.id,error:String(e)});}};
