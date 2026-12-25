import { useEffect, useRef, useState } from "react";
import { Mic, MicOff, Square, Volume2, VolumeX } from "lucide-react";
import type { Genie } from "./useGenie";

type Recognition = {
  lang: string; interimResults: boolean; continuous: boolean;
  start(): void; stop(): void; abort(): void;
  onresult: (event: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void;
  onend: () => void;
  onerror: (event: { error: string }) => void;
};
type SpeechWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

function plainText(text: string) {
  return text.replace(/\b(?:ORD|CONF)-[a-z0-9-]+|\b(?:R\d{3}|D\d{4})\b/gi, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*_\x60#~>|]/g, "")
    .replace(/₹\s*(\d+(?:,\d+)*(?:\.\d+)?)/g, "$1 rupees").replace(/\s+/g, " ").trim();
}

export function VoiceControls({ g, onTranscript }: { g: Genie; onTranscript: (text: string) => void }) {
  const w = window as SpeechWindow;
  const RecognitionAPI = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  const synth = window.speechSynthesis;
  const canSpeak = !!synth && typeof SpeechSynthesisUtterance !== "undefined";
  const mic = useRef<Recognition | null>(null);
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [hint, setHint] = useState("");
  const [enabled, setEnabled] = useState(false);
  const last = useRef<string>(undefined);

  function abort() {
    const active = mic.current;
    mic.current = null;
    try { active?.abort(); } catch { /* Browser already ended recognition. */ }
  }
  useEffect(() => () => { abort(); synth?.cancel(); }, [synth]);
  useEffect(() => {
    if (g.busy) { abort(); setInterim(""); setListening(false); }
  }, [g.busy]);
  useEffect(() => {
    const reply = g.finishedReply;
    if (!reply) { synth?.cancel(); return; }
    if (last.current === reply.id) return;
    last.current = reply.id;
    if (!enabled || !canSpeak) return;
    try {
      const speech = new SpeechSynthesisUtterance(plainText(reply.text));
      speech.lang = g.language;
      speech.onerror = event => {
        if (!["canceled", "interrupted"].includes(event.error)) setHint("Voice playback unavailable. Read the reply above.");
      };
      synth.cancel();
      synth.speak(speech);
    } catch { setHint("Voice playback unavailable."); }
  }, [g.finishedReply, enabled, g.language, synth, canSpeak]);

  function record() {
    if (!RecognitionAPI) return;
    setHint("");
    try {
      if (mic.current) { mic.current.stop(); return; }
      synth?.cancel();
      const active = new RecognitionAPI();
      mic.current = active;
      active.lang = g.language;
      active.interimResults = true;
      active.continuous = false;
      active.onresult = event => {
        if (mic.current !== active) return;
        const results = Array.from(event.results);
        const phrase = results.map(r => r[0].transcript).join(" ").trim();
        setInterim(phrase);
        if (phrase && results.every(r => r.isFinal)) {
          mic.current = null;
          setInterim(""); setListening(false); onTranscript(phrase);
        }
      };
      active.onend = () => {
        if (mic.current !== active) return;
        mic.current = null; setInterim(""); setListening(false);
      };
      active.onerror = ({ error }) => {
        if (mic.current !== active) return;
        active.onend();
        setHint(["not-allowed", "service-not-allowed"].includes(error) ? "Microphone permission denied. You can type instead."
          : error === "network" ? "Speech recognition is offline. Check your connection or type instead."
          : error === "audio-capture" ? "No microphone detected. Check the input device or type instead."
          : "I couldn't hear that. Please try again or type your message.");
      };
      active.start(); setListening(true);
    } catch {
      abort(); setListening(false); setInterim(""); setHint("Microphone unavailable. You can type instead.");
    }
  }
  const micLabel = !RecognitionAPI ? "Voice input unavailable in this browser" : listening ? "Stop listening" : "Voice input";
  const speakerLabel = !canSpeak ? "Voice replies unavailable in this browser" : enabled ? "Mute voice replies" : "Enable voice replies";
  return <>
    <button className={"icon microphone" + (listening ? " listening" : "")} type="button" title={micLabel}
      aria-label={micLabel} aria-pressed={listening} disabled={g.busy || !RecognitionAPI} onClick={record}>
      {!RecognitionAPI ? <MicOff/> : listening ? <Square fill="currentColor" size={14}/> : <Mic/>}
    </button>
    <div className="voice-settings">
      <button type="button" title="Switch voice language" aria-label="Switch voice language" disabled={listening}
        onClick={() => g.setLanguage(g.language === "en-IN" ? "hi-IN" : "en-IN")}>{g.language}</button>
      <button type="button" disabled={!canSpeak} aria-label={speakerLabel} aria-pressed={enabled} title={speakerLabel}
        onClick={() => { synth?.cancel(); setEnabled(!enabled); setHint(""); }}>
        {enabled ? <Volume2 size={17}/> : <VolumeX size={17}/>}<span>Read aloud</span>
      </button>
    </div>
    {(listening || hint) && <div role="status" className="voice-note">
      {listening ? "Listening… " + interim : hint}
      {hint && <button type="button" onClick={() => setHint("")}>Dismiss</button>}
    </div>}
  </>;
}
