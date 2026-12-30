import { useEffect, useRef, useState } from "react";
export function useAudio(running: boolean, cue: string) {
  const [metronome, setMetronome] = useState(false);
  const [voice, setVoice] = useState(false);
  const [localVoice, setLocalVoice] = useState<SpeechSynthesisVoice | null>(
    null,
  );
  const [audioError, setAudioError] = useState("");
  const context = useRef<AudioContext | null>(null);
  useEffect(() => {
    if (!("speechSynthesis" in window)) return;
    const update = () =>
      setLocalVoice(
        speechSynthesis
          .getVoices()
          .find((v) => v.localService && /^en\b/i.test(v.lang)) ?? null,
      );
    update();
    speechSynthesis.addEventListener("voiceschanged", update);
    return () => {
      speechSynthesis.removeEventListener("voiceschanged", update);
      speechSynthesis.cancel();
    };
  }, []);
  useEffect(() => {
    if (!metronome || !running || !context.current) return;
    const ctx = context.current;
    const period = 60 / 110;
    let next = ctx.currentTime + 0.05;
    let lastBeat: OscillatorNode | undefined;
    const schedule = () => {
      const now = ctx.currentTime;
      // After a timer stall, start at the next beat on the original grid.
      if (next < now) {
        // Allow a nanosecond of roundoff when a beat is due exactly now.
        const skipped = Math.ceil((now - next - 1e-9) / period);
        next = Math.max(now, next + skipped * period);
      }
      while (next < now + 0.1) {
        const oscillator = ctx.createOscillator();
        const gain = ctx.createGain();
        oscillator.frequency.value = 800;
        gain.gain.setValueAtTime(0.0001, next);
        gain.gain.exponentialRampToValueAtTime(0.12, next + 0.004);
        gain.gain.exponentialRampToValueAtTime(0.0001, next + 0.045);
        oscillator.connect(gain);
        gain.connect(ctx.destination);
        oscillator.start(next);
        oscillator.stop(next + 0.05);
        lastBeat = oscillator;
        next += period;
      }
    };
    schedule();
    const timer = window.setInterval(schedule, 25);
    return () => {
      clearInterval(timer);
      // The lookahead is shorter than one beat. Cancel it before the audio clock freezes.
      lastBeat?.stop();
      void ctx.suspend();
    };
  }, [metronome, running]);
  useEffect(() => {
    if (metronome && running) void context.current?.resume();
  }, [metronome, running]);
  useEffect(() => {
    if (!voice || !running || !localVoice) {
      if ("speechSynthesis" in window) speechSynthesis.cancel();
      return;
    }
    // Delay changes to avoid a stream of speech when tracking flickers.
    const timer = setTimeout(() => {
      speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(cue);
      utterance.voice = localVoice;
      utterance.lang = localVoice.lang;
      utterance.rate = 0.94;
      // Replacing or stopping a cue also reports an error. Only a real failure turns the voice off.
      utterance.onerror = (event) => {
        if (event.error !== "interrupted" && event.error !== "canceled")
          setVoice(false);
      };
      speechSynthesis.speak(utterance);
    }, 1200);
    return () => {
      clearTimeout(timer);
      speechSynthesis.cancel();
    };
  }, [voice, running, cue, localVoice]);
  useEffect(
    () => () => {
      void context.current?.close();
    },
    [],
  );
  const toggleMetronome = async () => {
    try {
      if (!context.current) context.current = new AudioContext();
      await context.current.resume();
      setMetronome((v) => !v);
      setAudioError("");
    } catch {
      setAudioError(
        "Audio is unavailable in this browser. Follow the on-screen rate.",
      );
      setMetronome(false);
    }
  };
  return {
    metronome,
    toggleMetronome,
    voice,
    toggleVoice: () => setVoice((v) => !v),
    voiceAvailable: !!localVoice,
    audioError,
  };
}
