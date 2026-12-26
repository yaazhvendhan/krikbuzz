export interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly 0: { readonly transcript: string };
}

export interface SpeechRecognitionEventLike {
  readonly results: ArrayLike<SpeechRecognitionResultLike>;
}

export interface SpeechRecognitionErrorEventLike {
  readonly error: string;
}

export interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

interface SpeechWindow {
  SpeechRecognition?: SpeechRecognitionCtor;
  webkitSpeechRecognition?: SpeechRecognitionCtor;
}

export function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const win = window as unknown as SpeechWindow;
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function isSpeechRecognitionSupported(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

export function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof window.SpeechSynthesisUtterance === 'function'
  );
}

function scoreVoice(voice: SpeechSynthesisVoice): number {
  const name = voice.name.toLowerCase();
  const lang = voice.lang.toLowerCase();
  let score = 0;

  if (lang === 'en-in') score += 40;
  else if (lang === 'en-gb' || lang === 'en-us') score += 35;
  else if (lang.startsWith('en')) score += 25;

  // Prefer smoother cloud/natural voices over robotic espeak defaults
  if (name.includes('natural') || name.includes('neural')) score += 100;
  if (name.includes('google')) score += 80;
  if (name.includes('microsoft') && !name.includes('espeak')) score += 60;
  if (name.includes('samantha') || name.includes('daniel') || name.includes('rishi')) score += 60;
  if (name.includes('espeak')) score -= 50;
  if (!voice.localService) score += 20;

  return score;
}

export function getRankedVoices(): SpeechSynthesisVoice[] {
  if (!isSpeechSynthesisSupported()) {
    return [];
  }
  try {
    return [...window.speechSynthesis.getVoices()].sort((a, b) => scoreVoice(b) - scoreVoice(a));
  } catch {
    return [];
  }
}

export function speakText(text: string, preferredVoiceName?: string): boolean {
  if (!isSpeechSynthesisSupported()) {
    return false;
  }
  try {
    const synth = window.speechSynthesis;
    const voices = getRankedVoices();
    synth.cancel();
    synth.resume();

    const utterance = new window.SpeechSynthesisUtterance(text);
    const chosen =
      (preferredVoiceName ? voices.find((v) => v.name === preferredVoiceName) : undefined) ??
      voices[0];

    if (chosen) {
      utterance.voice = chosen;
      utterance.lang = chosen.lang;
    } else {
      utterance.lang = 'en-US';
    }
    utterance.rate = 0.98;
    utterance.pitch = 1.0;
    synth.speak(utterance);
    return true;
  } catch {
    return false;
  }
}

export function stopSpeaking(): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return;
  }
  try {
    window.speechSynthesis.cancel();
  } catch {
    // Ignore synthesis cancel errors
  }
}
