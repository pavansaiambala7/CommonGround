let audio: AudioContext | null = null;

/** Browsers only allow sound after the person has touched the page once. Called once, on the first touch. */
export function unlockSound(): () => void {
  const unlock = () => {
    audio ??= new AudioContext();
    void audio.resume();
  };
  window.addEventListener('pointerdown', unlock, { once: true });
  window.addEventListener('keydown', unlock, { once: true });
  return () => {
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
  };
}

/** Three rising tones plus vibration: noticed in a pocket and over an engine (§6.4 "Hands full, eyes busy"). */
export function soundAlarm(): void {
  navigator.vibrate?.([400, 150, 400, 150, 800]);
  if (!audio || audio.state !== 'running') return;
  [660, 880, 1100].forEach((hz, i) => {
    const t = audio!.currentTime + i * 0.28;
    const tone = audio!.createOscillator();
    const volume = audio!.createGain();
    tone.frequency.value = hz;
    tone.type = 'square';
    volume.gain.setValueAtTime(0.25, t);
    volume.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
    tone.connect(volume).connect(audio!.destination);
    tone.start(t);
    tone.stop(t + 0.26);
  });
}

/** Keeps the screen of someone on scene awake while the page is open. Only works over https; does nothing elsewhere. */
export function keepAwake(): () => void {
  let lock: WakeLockSentinel | null = null;
  let stopped = false;
  const ask = () => {
    if (document.hidden || stopped) return;
    navigator.wakeLock?.request('screen').then(
      (l) => {
        if (stopped) void l.release();
        else lock = l;
      },
      () => undefined,
    );
  };
  ask();
  document.addEventListener('visibilitychange', ask);
  return () => {
    stopped = true;
    document.removeEventListener('visibilitychange', ask);
    void lock?.release();
  };
}
