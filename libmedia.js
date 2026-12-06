import {audioLog,watchAudio,onKeypad,attachAudio} from "./audio-diagnostics.js";
import { transcode } from "./transcode.js"

/* CloudPhone supports native HTMLAudioElement and Blob URLs, not Web Audio. */
export const cloudPhone = () => typeof navigator.hasFeature === 'function' || !!navigator.volumeManager || /CloudPhone|Puffin/i.test(navigator.userAgent);
let audioSupported = true;
export async function detectAudio() {
    if (typeof navigator.hasFeature !== 'function') return;
    try { const capability = await Promise.race([navigator.hasFeature('AudioPlay'), new Promise(resolve => setTimeout(() => resolve('timeout'), 700))]); audioLog('AudioPlay capability: '+capability); } catch (_) {}
}
export const soundOn = () => { try { return localStorage.getItem('j2me.sound.v2') !== 'off'; } catch (e) { return false; } };
function deadline(p, ms) {
    let timer;
    return Promise.race([p, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Media timeout')), ms); })]).finally(() => clearTimeout(timer));
}

function makeFakeMedia() {
    const el = new EventTarget();
    Object.assign(el, { style: {}, controls: false, paused: true, currentTime: 0, duration: 1, volume: 1, loop: false, muted: false, readyState: 4, videoWidth: 0, videoHeight: 0 });
    let t = null;
    el.play = async () => { el.paused = false; clearTimeout(t); if (!el.loop) t = setTimeout(() => { el.paused = true; el.dispatchEvent(new Event('ended')); }, 300); };
    el.pause = () => { el.paused = true; clearTimeout(t); };
    return el;
}

export function makeSilentMidi() {
    const p = new EventTarget(); let t = null, looping = false;
    p.duration = 1; p.volume = 1;
    p.setSequence = async () => 1;
    p.play = () => { clearTimeout(t); if (!looping) t = setTimeout(() => p.dispatchEvent(new Event('end-of-media')), 300); };
    p.loop = n => { looping = !!n; };
    p.stop = () => clearTimeout(t);
    p.shortEvent = () => {}; p.seek = () => {}; p.close = () => clearTimeout(t);
    p.getPosition = async () => 0;
    return p;
}


export class LibMedia {
    constructor() {

    }

    async init() {

    }


    async close() {
        // close players?
    }

    createMediaPlayer() {
        return new MediaPlayer();
    }

}


function unlockMediaElement(mediaElement) {
    const b = document.body;
    const events = ['touchstart','touchend', 'mousedown','keydown'];
    events.forEach(e => b.addEventListener(e, unlock, false));
    function unlock() {
        console.log('muted: unmuting');
        mediaElement.muted = false;
        events.forEach(e => b.removeEventListener(e, unlock));
    }
}




function setMediaBlob(mediaElement, blob, tag) {
    // why the HELL isn't this possible with srcObject???
    // tests show that we can NEVER revoke the object url, not even after
    // receiving the "ended" event.
    // possible workaround would be to

    if (mediaElement.src && mediaElement.src.startsWith('blob:')) {
        URL.revokeObjectURL(mediaElement.src);
    }

    const objectUrl = URL.createObjectURL(blob);
    console.log('objurl: creatin', tag, objectUrl);

    const cleanup = (e) => {
        console.log('objurl: removin', tag, objectUrl);
        URL.revokeObjectURL(objectUrl);
        mediaElement.removeEventListener('loadeddata', cleanup);
        mediaElement.removeEventListener('error', cleanup);
    };

    mediaElement.addEventListener('loadeddata', cleanup);
    mediaElement.addEventListener('error', cleanup);
    mediaElement.src = objectUrl;
}


const mp3Types = [
    'audio/mp3',
    'audio/mpeg3',
    'audio/x-mp3',
    'audio/x-mpeg-3',
    'audio/x-mpeg3'
];

export class MediaPlayer extends EventTarget {
    static snapshotCtx = null;
    static _finalizer = new FinalizationRegistry(objectUrl => {
        console.warn('closing mediaplayer via finalizer');
        URL.revokeObjectURL(objectUrl);
    });

    constructor() {
        super();

        // Create a MediaSource and a hidden video element.

        this.nativeAudio = cloudPhone();
        this.silent = !soundOn();
        this.closed = false;
        this.mediaElement = this.silent ? makeFakeMedia() : document.createElement(this.nativeAudio ? "audio" : "video");
        if (!this.silent) {
            this.mediaElement.preload = "metadata";
            this.mediaElement.playsInline = true;
            this.mediaElement.setAttribute("x-puffin-playsinline", "");
        }
        this.mediaElement.controls = true;
        // Hide video element by default (only audio will be played).
        if(this.nativeAudio && !this.silent){attachAudio(this.mediaElement);watchAudio(this.mediaElement,'Sample');}else this.mediaElement.style.display = "none";

        // Listen for media ending to dispatch an event.
        this.mediaElement.addEventListener("playing", () => {
            this.maybeSetupFrameDisplay();
        });

        this.mediaElement.addEventListener("waiting", () => {
            this.stopFrameDisplay();
        });
        this.mediaElement.addEventListener("pause", () => {
            this.stopFrameDisplay();
        });


        // Listen for media ending to dispatch an event.
        this.mediaElement.addEventListener("ended", () => {
            this.stopFrameDisplay();
            this.dispatchEvent(new Event("end-of-media"));
        });


        // Video drawing configuration (for canvas)
        this.videoCtx = null;
        this.videoX = 0; this.videoY = 0;
        this.videoW = 0; this.videoH = 0;
        this.videoFullscreen = false;
        this.videoAnimationFrame = null; // lateron should use request video frame callback
        // not widely available yet
        this.onVideoFramePainter = null;

        // tests show that we don't need to attach this element to the body
        // that's good, otherwise we'd need a finalizer [for this object]
        // that detaches it
    }

    // Use real HTML audio for CloudPhone. Any failed media load becomes silent
    // rather than throwing through the Java bridge or waiting indefinitely.
    fallback(reason) {
        if (this.closed || this.silent) return;
        audioLog("Sample fallback: "+reason);console.warn("Audio fallback", reason);this.cancelUnlock?.();
        const old = this.mediaElement;
        try { old.pause(); old.removeAttribute("src"); old.load(); } catch (_) {} old.remove?.();
        if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
        this.objectUrl = null;
        this.constructor._finalizer?.unregister(this);
        const fake = makeFakeMedia();
        fake.loop = old.loop;
        fake.volume = old.volume;
        fake.addEventListener("ended", () => this.dispatchEvent(new Event("end-of-media")));
        this.mediaElement = fake;
        this.silent = true;
        this.stopFrameDisplay();
    }
    async load(buffer, contentType = null) {
        if (this.silent) return true;
        if (this.closed) return false;
        try {
            const type = String(contentType || "").toLowerCase().split(";")[0].trim();
            const aliases = {"audio/mp3":"audio/mpeg","audio/x-wav":"audio/wav","audio/wave":"audio/wav","audio/x-mpeg":"audio/mpeg","audio/mpeg3":"audio/mpeg"};
            const mime = aliases[type] || (mp3Types.includes(type) ? "audio/mpeg" : type);
            let blob;
            if (mime.startsWith("audio/") && (this.nativeAudio ? /^(audio\/(mpeg|wav|mp4|aac|ogg|opus))$/.test(mime) : this.mediaElement.canPlayType(mime))) {
                blob = new Blob([buffer], {type:mime});
            } else {
                const transcoded = await deadline(transcode(buffer.slice(0)), 12000);
                if (!transcoded) throw new Error("Unsupported media format");
                blob = new Blob([transcoded], {type:this.nativeAudio ? "audio/mp4" : "video/mp4"});
            }
            if (this.closed) return false;
            if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
            this.constructor._finalizer?.unregister(this);
            const el = this.mediaElement;
            if(this.nativeAudio){
                this.objectUrl=URL.createObjectURL(blob);
                this.constructor._finalizer?.register(this,this.objectUrl,this);
                el.src=this.objectUrl;audioLog("Sample loaded "+blob.type+" "+blob.size+" bytes (no metadata wait)");
                return !this.closed;
            }
            let cleanup;
            const ready = new Promise((resolve,reject) => {
                const loaded = () => resolve(true);
                const error = () => reject(new Error("Media decoding failed"));
                cleanup = () => {el.removeEventListener("loadedmetadata",loaded);el.removeEventListener("error",error);};
                el.addEventListener("loadedmetadata",loaded);
                el.addEventListener("error",error);
            });
            this.objectUrl = URL.createObjectURL(blob);
            this.constructor._finalizer?.register(this,this.objectUrl,this);
            try {el.src = this.objectUrl; await deadline(ready,8000);} finally {cleanup();}
            return !this.closed;
        } catch (e) {
            if (this.closed) return false;
            this.fallback(e);
            return true;
        }
    }

    maybeSetupFrameDisplay() {
        if(this.nativeAudio || this.silent)return;
        const isPlaying = !this.mediaElement.paused && this.mediaElement.readyState > 2;
        if (!this.nativeAudio && !this.silent && isPlaying && this.videoCtx) {
            this._drawVideoFrame();
        }
    }

    stopFrameDisplay() {
        if (this.videoAnimationFrame) {
            cancelAnimationFrame(this.videoAnimationFrame);
            this.videoAnimationFrame = null;
        }
    }

    _drawVideoFrame() {
        if (!this.videoCtx) return;
        try {
            const videoWidth = this.mediaElement.videoWidth;
            const videoHeight = this.mediaElement.videoHeight;

            if (this.videoFullscreen) {
                const canvasWidth = this.videoCtx.canvas.width;
                const canvasHeight = this.videoCtx.canvas.height;

                const canvasAspectRatio = canvasWidth / canvasHeight;
                const videoAspectRatio = videoWidth / videoHeight;

                let drawWidth, drawHeight, drawX, drawY;

                if (videoAspectRatio > canvasAspectRatio) {
                  drawWidth = canvasWidth;
                  drawHeight = canvasWidth / videoAspectRatio;
                  drawX = 0;
                  drawY = (canvasHeight - drawHeight) / 2;
                } else {
                  drawHeight = canvasHeight;
                  drawWidth = canvasHeight * videoAspectRatio;
                  drawX = (canvasWidth - drawWidth) / 2;
                  drawY = 0;
                }

                this.videoCtx.drawImage(this.mediaElement, drawX, drawY, drawWidth, drawHeight);
            } else {
                this.videoCtx.drawImage(this.mediaElement, this.videoX, this.videoY, this.videoW || videoWidth, this.videoH || videoHeight);
            }

            this.onVideoFramePainter();
        } catch (e) {
            console.error("Error drawing video frame", e);
        }
        this.videoAnimationFrame = requestAnimationFrame(() => this._drawVideoFrame());
    }

    async play() {
        if (this.closed) return;
        try {
            await deadline(Promise.resolve(this.mediaElement.play()), 5000);
        } catch (e) {
            if (this.closed) return;
            if (e.name === "NotAllowedError" && this.nativeAudio) {
                audioLog("Sample awaiting keypad activation");this.cancelUnlock?.();this.cancelUnlock=onKeypad(()=>{this.cancelUnlock=null;if(!this.closed)this.play();});return;
            }
            if (e.name === "NotAllowedError") {
                try {
                    this.mediaElement.muted = true;
                    unlockMediaElement(this.mediaElement);
                    await deadline(Promise.resolve(this.mediaElement.play()), 5000);
                    return;
                } catch (_) {}
            }
            this.fallback(e);
            await this.mediaElement.play();
        }
    }

    pause() {
        this.cancelUnlock?.();this.cancelUnlock=null;this.mediaElement.pause();
    }

    stop() {
        this.pause();
        try { this.mediaElement.currentTime = 0; } catch (_) {}
    }

    get volume() {
        return this.mediaElement.volume;
    }

    set volume(v) {
        try { this.mediaElement.volume = Math.max(0,Math.min(1,Number(v)||0)); } catch (_) {}
    }

    get duration() {
        return this.mediaElement.duration;
    }

    get position() {
        return this.mediaElement.currentTime;
    }

    get videoWidth() {
        return this.mediaElement.videoWidth;
    }

    get videoHeight() {
        return this.mediaElement.videoHeight;
    }

    seek(time) {
        if (Number.isFinite(time)) { try { this.mediaElement.currentTime = Math.max(0,time); } catch (_) {} }
    }


    configureVideo(ctx, cb, x=0, y=0, w=0, h=0, fullscreen=false) {
        if (ctx) {
            this.videoCtx = ctx;
            this.videoX = x;
            this.videoY = y;
            this.videoFullscreen = fullscreen;
            this.videoW = w; this.videoH = h;
            this.onVideoFramePainter = cb;
            this.maybeSetupFrameDisplay();
        } else {
            // Disable video drawing.
            this.videoCtx = null;
            this.stopFrameDisplay();
        }
    }

    setLooping(loop) {
        this.mediaElement.loop = !!loop;
    }

    close() {
        this.closed = true;
        this.cancelUnlock?.();this.stopFrameDisplay();
        try { this.mediaElement.pause(); this.mediaElement.removeAttribute?.("src"); this.mediaElement.load?.(); } catch (_) {} this.mediaElement.remove?.();
        if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
        this.objectUrl = null;
        this.constructor._finalizer?.unregister(this);
    }

    async getSnapshot(type) {
        if (!this.mediaElement.videoWidth || !this.mediaElement.videoHeight) {
            return null;
        }

        if (!this.constructor.snapshotCtx) {
            const canvas = document.createElement('canvas');
            canvas.width = this.mediaElement.videoWidth;
            canvas.height = this.mediaElement.videoHeight;
            this.constructor.snapshotCtx = canvas.getContext('2d');
        }

        const canvas = this.constructor.snapshotCtx.canvas;
        this.constructor.snapshotCtx.drawImage(this.mediaElement, 0, 0, canvas.width, canvas.height);

        return await new Promise(resolve => {
            canvas.toBlob(
                async (blob) => {
                    resolve(blob ? (await blob.arrayBuffer()) : null);
                },
                type,
                0.9
            );
        });
    }
}





export class FFPlayer extends EventTarget {
    // this MUST be explicitly closed as it holds the audio buffer
    // this is equivalent to a "Clip" class, so only valid for one audio

    static _unregister = ([client, node, gainNode]) => {
        client.send({ cmd: "close" });
        node.disconnect();
        gainNode.disconnect();
    };

    static _finalizer = new FinalizationRegistry(args => {
        console.warn('closing ffplayer via finalizer');

        this._unregister(args);
    });

    constructor(audioContext, destination) {
        super();

        this.gainNode = audioContext.createGain();
        this.gainNode.gain.value = 1;

        this.gainNode.connect(destination);

        this.node = new AudioWorkletNode(audioContext, 'ff-player', {
            outputChannelCount: [2]
        });
        this.node.connect(this.gainNode);
        this.client = new CmdClient(this.node.port);

        const weakThis = new WeakRef(this); // it got crazy pretty fast..

        this.node.port.onmessage = e => {
            if (e.data?.replyFor) return; // these are for client.. should we use cancel?

            if (e.data === 'end-of-media') {
                console.log('dispatchin eom');

                weakThis.deref()?.dispatchEvent(new Event('end-of-media'));
            }
        };

        this.duration = 0;

        this.loaded = false;

        FFPlayer._finalizer.register(this, [this.client, this.node, this.gainNode], this);
    }

    // this is just relays the promise
    send(what, transfer = []) {
        return this.client.send(what, transfer);
    }

    async load(buffer, contentType = null) {
        const duration = await this.send({ cmd: "load", buffer, contentType }); //hmm, no transfer.. we're not sure
        this.duration = duration;

    }


    play() {
        this.send({ cmd: "play" });
    }

    loop(times) {
        this.send({ cmd: "loop", times });
    }

    stop() {
        this.send({ cmd: "stop" });
    }


    // async
    getPosition() {
        return this.send({ cmd: "getPosition" });
    }

    seek(pos) {
        return this.send({ cmd: "seek", pos });
    }

    close() {
        FFPlayer._unregister([this.client, this.node, this.gainNode]);
        FFPlayer._finalizer.unregister(this);
    }

    get volume() {
        return this.gainNode.gain.value;
    }

    set volume(v) {
        this.gainNode.gain.value = v;
    }
}
