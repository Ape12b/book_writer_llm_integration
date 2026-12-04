import { afterEach, describe, expect, it, vi } from 'vitest';
import { playBansheeReply, playQuartermasterLine, playShriek, stopAllShrieks } from './shriek';
class FakeContext {
  static made: FakeContext[] = [];
  state = 'running'; currentTime = 0; destination = {};
  constructor() { FakeContext.made.push(this); }
  createGain() { return { gain: { setValueAtTime() { /* stub */ }, exponentialRampToValueAtTime() { /* stub */ } }, connect() { /* stub */ } }; }
  createOscillator() { return { type: '', frequency: { setValueAtTime() { /* stub */ }, exponentialRampToValueAtTime() { /* stub */ } }, connect() { /* stub */ }, start() { /* stub */ }, stop() { /* stub */ } }; }
  async close() { this.state = 'closed'; }
}
afterEach(() => { stopAllShrieks(); FakeContext.made = []; vi.useRealTimers(); vi.unstubAllGlobals(); });
describe('shriek registry', () => {
  it('stopAllShrieks closes every audio context that is still open (the refuge calls it on opening)', () => {
    vi.stubGlobal('window', { AudioContext: FakeContext });
    playShriek(); playShriek();
    expect(FakeContext.made.map((c) => c.state)).toEqual(['running', 'running']);
    stopAllShrieks();
    expect(FakeContext.made.map((c) => c.state)).toEqual(['closed', 'closed']);
    stopAllShrieks(); // idempotent
  });
  it('a stop function returned earlier is safe to call again', () => {
    vi.stubGlobal('window', { AudioContext: FakeContext });
    const stop = playShriek();
    stop(); stop();
    expect(FakeContext.made[0]!.state).toBe('closed');
  });
});

describe('quartermaster performance cleanup', () => {
  class FakeAudio {
    static made: FakeAudio[] = [];
    preload = ''; volume = 1; playbackRate = 1;
    onended: (() => void) | null = null; onerror: (() => void) | null = null;
    play = vi.fn(async () => undefined); pause = vi.fn(); removeAttribute = vi.fn(); load = vi.fn();
    constructor(readonly src: string) { FakeAudio.made.push(this); }
  }
  const setup = () => {
    vi.useFakeTimers(); FakeAudio.made = [];
    vi.stubGlobal('window', { AudioContext: FakeContext, setTimeout, clearTimeout });
    vi.stubGlobal('Audio', FakeAudio);
  };
  it('cancelling a performance releases audio without advancing the scene', async () => {
    setup(); const ended = vi.fn(); const stop = playBansheeReply(ended); stop(); stop();
    await vi.advanceTimersByTimeAsync(11000);
    expect(FakeAudio.made[0]!.pause).toHaveBeenCalledOnce();
    expect(ended).not.toHaveBeenCalled();
    expect(FakeContext.made).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('the refuge silences the line without queuing a recovery line', async () => {
    setup(); const ended = vi.fn(); playBansheeReply(ended);
    expect(FakeAudio.made[0]!.play).toHaveBeenCalledOnce();
    stopAllShrieks();
    expect(FakeAudio.made[0]!.pause).toHaveBeenCalledOnce();
    expect(ended).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('natural completion advances once, independently of a fixed four-second timer', () => {
    setup(); const ended = vi.fn(); playBansheeReply(ended);
    const complete = FakeAudio.made[0]!.onended!;
    complete(); complete();
    expect(ended).toHaveBeenCalledOnce();
    expect(ended).toHaveBeenCalledWith('ended');
    expect(vi.getTimerCount()).toBe(0);
  });
  it('starting another line cancels the previous performance and its callback', async () => {
    setup(); const oldEnded = vi.fn(); playQuartermasterLine('banshee', oldEnded);
    const previous = FakeAudio.made[0]!, oldComplete = previous.onended!;
    playQuartermasterLine('banshee'); oldComplete();
    expect(previous.pause).toHaveBeenCalledOnce();
    expect(oldEnded).not.toHaveBeenCalled();
    expect(FakeAudio.made[1]!.src).toBe('./hold/voice-v2/banshee.wav');
    expect(FakeAudio.made[1]!.playbackRate).toBe(1);
    stopAllShrieks();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('failed playback ends the visual cue once and releases its timer', async () => {
    setup(); const ended = vi.fn(); playBansheeReply(ended);
    const failed = FakeAudio.made[0]!.onerror!;
    failed(); failed();
    expect(ended).toHaveBeenCalledOnce();
    expect(ended).toHaveBeenCalledWith('error');
    expect(FakeAudio.made[0]!.pause).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('an unavailable replacement reports an error without requesting a missing file', async () => {
    setup(); const ended = vi.fn(); playQuartermasterLine('recovery', ended);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeAudio.made).toHaveLength(0);
    expect(ended).toHaveBeenCalledWith('error');
    expect(vi.getTimerCount()).toBe(0);
  });
});
