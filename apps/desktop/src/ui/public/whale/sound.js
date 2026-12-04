// Music from the user's supplied film; real humpback calls from NOAA Fisheries.
export class Soundscape {
 constructor(){this.ready=false;this.muted=false;this.sources=[];this.musicVolume=.48;this.whaleVolume=.32;this.loaded=this.load();}
 async load(){
  const data=await Promise.all(['reference_soundtrack.wav','humpback_noaa.mp3'].map(async f=>{const r=await fetch('./assets/audio/'+f);if(!r.ok)throw Error('Audio could not load');return r.arrayBuffer()}));this.raw=data;return true;
 }
 async start(){
  if(!this.ctx){
   this.ctx=new (window.AudioContext||window.webkitAudioContext)();this.master=this.ctx.createGain();this.master.gain.value=this.muted?0:.8;const limiter=this.ctx.createDynamicsCompressor();limiter.threshold.value=-12;limiter.ratio.value=4;this.master.connect(limiter);this.analyser=this.ctx.createAnalyser();this.analyser.fftSize=2048;limiter.connect(this.analyser);this.analyser.connect(this.ctx.destination);this.music=this.ctx.createGain();this.calls=this.ctx.createGain();this.music.connect(this.master);this.calls.connect(this.master);
  }
  await this.ctx.resume();await this.loaded;
  if(!this.ready){
   this.buffers=await Promise.all(this.raw.map(b=>this.ctx.decodeAudioData(b.slice(0))));this.norm=this.buffers.map(b=>{let sum=0,n=0;for(let c=0;c<b.numberOfChannels;c++){const d=b.getChannelData(c);for(let i=0;i<d.length;i+=8){sum+=d[i]*d[i];n++;}}return Math.min(8,.07/Math.sqrt(sum/n))});this.ready=true;this.nextMusic=this.ctx.currentTime+.03;this.nextCall=this.ctx.currentTime+2.5;this.timer=setInterval(()=>this.schedule(),350);
  }
  this.setVolumes(this.musicVolume,this.whaleVolume);this.schedule();
 }
 schedule(){
  if(!this.ready||this.ctx.state!=='running')return;
  const now=this.ctx.currentTime;
  if(this.nextMusic<now+1){
   const duration=this.buffers[0].duration,crossfade=.8;this.play(this.buffers[0],this.music,Math.max(now+.02,this.nextMusic),crossfade);this.nextMusic+=duration-crossfade;
  }
  if(this.nextCall<now+.5){this.play(this.buffers[1],this.calls,Math.max(now+.02,this.nextCall),.75);this.nextCall+=this.buffers[1].duration+8;}
 }
 play(buffer,target,at,fade){
  const source=this.ctx.createBufferSource();source.buffer=buffer;const gain=this.ctx.createGain();gain.gain.setValueAtTime(0,at);gain.gain.linearRampToValueAtTime(1,at+fade);gain.gain.setValueAtTime(1,at+buffer.duration-fade);gain.gain.linearRampToValueAtTime(0,at+buffer.duration);source.connect(gain);gain.connect(target);source.start(at);this.sources.push(source);source.onended=()=>{source.disconnect();gain.disconnect();this.sources=this.sources.filter(s=>s!==source)};
 }
 setVolumes(music,calls){this.musicVolume=music;this.whaleVolume=calls;if(this.ready){this.music.gain.setTargetAtTime(music*this.norm[0],this.ctx.currentTime,.08);this.calls.gain.setTargetAtTime(calls*this.norm[1],this.ctx.currentTime,.08)}}
 mute(value){this.muted=value;if(this.ctx)this.master.gain.setTargetAtTime(value?0:.8,this.ctx.currentTime,.06)}
 async pause(){if(this.ctx?.state==='running')await this.ctx.suspend()}
 async resume(){await this.start()}
 restart(){if(!this.ctx)return;for(const s of this.sources){try{s.stop()}catch{}}this.sources=[];this.nextMusic=this.ctx.currentTime+.03;this.nextCall=this.ctx.currentTime+2.5;this.schedule()}
 state(){let outputRMS=0;if(this.analyser){const b=new Float32Array(this.analyser.fftSize);this.analyser.getFloatTimeDomainData(b);outputRMS=Math.sqrt(b.reduce((s,x)=>s+x*x,0)/b.length)}return {ready:this.ready,context:this.ctx?.state??'not-started',muted:this.muted,musicVolume:this.musicVolume,whaleVolume:this.whaleVolume,sources:this.sources.length,durations:this.buffers?.map(b=>b.duration),outputRMS}}
}
