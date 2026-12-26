import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, askMatch } from '../lib/api.js';
import {
  getRankedVoices,
  getSpeechRecognitionCtor,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  speakText,
  stopSpeaking,
  type SpeechRecognitionLike,
} from '../lib/voice.js';
import { AlertIcon, MicIcon, SendIcon, SparkleIcon, SpeakerIcon } from './Icons.js';

interface AskPanelProps {
  matchId: string;
}

interface QaItem {
  id: number;
  question: string;
  answer: string;
  isRefusal: boolean;
}

const SUGGESTIONS = [
  'Who is the top scorer?',
  'What is the current score and run rate?',
  'Who has the most wickets?',
  'How many extras have been bowled?',
  'How many wickets fell in over 1?',
] as const;

export function AskPanel({ matchId }: AskPanelProps) {
  const [question, setQuestion] = useState('');
  const [items, setItems] = useState<QaItem[]>([]);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [speakEnabled, setSpeakEnabled] = useState(false);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [selectedVoice, setSelectedVoice] = useState('');
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const speakEnabledRef = useRef(speakEnabled);
  speakEnabledRef.current = speakEnabled;
  const selectedVoiceRef = useRef(selectedVoice);
  selectedVoiceRef.current = selectedVoice;

  const speechSupported = isSpeechRecognitionSupported();
  const synthesisSupported = isSpeechSynthesisSupported();

  useEffect(() => {
    if (!synthesisSupported) {
      return;
    }
    const loadVoices = () => {
      const ranked = getRankedVoices();
      setVoices(ranked);
      if (ranked.length > 0) {
        setSelectedVoice((prev) =>
          prev && ranked.some((v) => v.name === prev) ? prev : (ranked[0]?.name ?? ''),
        );
      }
    };
    loadVoices();
    window.speechSynthesis.addEventListener?.('voiceschanged', loadVoices);
    return () => {
      window.speechSynthesis.removeEventListener?.('voiceschanged', loadVoices);
    };
  }, [synthesisSupported]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
      stopSpeaking();
    };
  }, []);

  const submitQuestion = async (rawQuestion: string) => {
    const trimmed = rawQuestion.trim();
    if (!trimmed || asking) {
      return;
    }
    setError(null);
    setAsking(true);

    try {
      const answer = await askMatch(matchId, trimmed);
      const isRefusal = answer.toLowerCase().includes("don't have enough data");
      setItems((prev) => [...prev, { id: prev.length + 1, question: trimmed, answer, isRefusal }]);
      setQuestion('');
      if (speakEnabledRef.current) {
        speakText(answer, selectedVoiceRef.current || undefined);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.reason ?? err.message);
      } else {
        setError('Unable to reach match analyst. Try again.');
      }
    } finally {
      setAsking(false);
    }
  };

  const handleToggleVoiceInput = () => {
    setVoiceNotice(null);

    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    const RecognitionCtor = getSpeechRecognitionCtor();
    if (!RecognitionCtor) {
      setVoiceNotice('Voice input is not supported in this browser. Type your question instead.');
      return;
    }

    try {
      const recognition = new RecognitionCtor();
      recognition.lang = 'en-IN';
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;

      recognition.onresult = (event) => {
        const transcript = event.results[0]?.[0]?.transcript?.trim();
        if (transcript) {
          setQuestion(transcript);
          void submitQuestion(transcript);
        }
      };
      recognition.onerror = (event) => {
        setListening(false);
        setVoiceNotice(
          event.error === 'not-allowed'
            ? 'Microphone permission denied. Allow mic access to use voice Q&A.'
            : `Voice recognition stopped (${event.error}). Try again.`,
        );
      };
      recognition.onend = () => {
        setListening(false);
      };

      recognitionRef.current = recognition;
      setListening(true);
      recognition.start();
    } catch {
      setListening(false);
      setVoiceNotice('Could not start voice recognition in this browser.');
    }
  };

  const handleToggleSpeak = () => {
    setVoiceNotice(null);
    if (!synthesisSupported) {
      setVoiceNotice('Spoken answer readout is not supported in this browser.');
      return;
    }
    setSpeakEnabled((prev) => {
      const next = !prev;
      if (!next) {
        stopSpeaking();
      }
      return next;
    });
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitQuestion(question);
  };

  return (
    <section
      aria-label="Ask the Match AI analyst"
      className="flex h-[520px] flex-col rounded-2xl border border-slate-800/80 bg-slate-900/70 lg:h-[min(600px,calc(100vh-14rem))]"
    >
      <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 px-4 py-3">
        <div className="flex items-center gap-2">
          <SparkleIcon className="h-4 w-4 text-indigo-400" />
          <h2 className="text-sm font-bold text-white">Ask the Match</h2>
        </div>
        <button
          type="button"
          onClick={handleToggleSpeak}
          aria-pressed={speakEnabled}
          aria-label={speakEnabled ? 'Mute spoken answers' : 'Read answers aloud'}
          title={
            synthesisSupported
              ? speakEnabled
                ? 'Spoken readout on'
                : 'Read answers aloud'
              : 'Speech synthesis unavailable'
          }
          className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
            speakEnabled
              ? 'bg-indigo-500/20 text-indigo-200 ring-1 ring-inset ring-indigo-500/40'
              : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
          }`}
        >
          <SpeakerIcon className="h-3.5 w-3.5" />
          <span>{speakEnabled ? 'Voice On' : 'Read Aloud'}</span>
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3">
        {items.length === 0 && !asking ? (
          <div className="flex h-full flex-col justify-center">
            <div className="text-center">
              <SparkleIcon className="mx-auto h-8 w-8 text-indigo-400/70" />
              <p className="mt-2 text-sm font-medium text-slate-200">
                Ask anything about live match stats
              </p>
              <p className="mt-1 text-xs text-slate-500">
                SQL-grounded answers — zero guessing.{' '}
                {speechSupported ? 'Tap the mic to ask by voice.' : 'Type below to ask.'}
              </p>
            </div>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => void submitQuestion(s)}
                  className="rounded-full border border-slate-700 bg-slate-950/80 px-3 py-1.5 text-xs text-slate-300 transition hover:border-indigo-400/60 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <ul className="space-y-3">
            {items.map((item) => (
              <li key={item.id} className="animate-fade-in space-y-1.5">
                <div className="flex justify-end">
                  <p className="max-w-[85%] rounded-2xl rounded-tr-sm bg-indigo-500/20 px-3.5 py-2 text-sm text-indigo-100 ring-1 ring-inset ring-indigo-500/30">
                    {item.question}
                  </p>
                </div>
                <div className="flex justify-start">
                  <p
                    className={`max-w-[90%] rounded-2xl rounded-tl-sm px-3.5 py-2 text-sm leading-relaxed ${
                      item.isRefusal
                        ? 'border border-amber-500/30 bg-amber-500/10 text-amber-200'
                        : 'bg-slate-800 text-slate-100'
                    }`}
                  >
                    {item.answer}
                  </p>
                </div>
              </li>
            ))}
            {asking && (
              <li className="flex justify-start" aria-busy="true">
                <div className="flex items-center gap-1.5 rounded-2xl bg-slate-800 px-3.5 py-2.5 text-xs text-slate-400">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-400" />
                  Querying match snapshot…
                </div>
              </li>
            )}
          </ul>
        )}
      </div>

      <div className="border-t border-slate-800/80 p-3">
        {speakEnabled && voices.length > 1 && (
          <div className="mb-2.5 flex items-center gap-2">
            <label htmlFor="ask-voice-select" className="shrink-0 text-[11px] text-slate-400">
              Voice
            </label>
            <select
              id="ask-voice-select"
              value={selectedVoice}
              onChange={(e) => {
                setSelectedVoice(e.target.value);
                speakText('Voice updated.', e.target.value);
              }}
              className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200 focus-visible:border-indigo-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/40"
            >
              {voices
                .filter((v) => v.lang.toLowerCase().startsWith('en') || v.name === selectedVoice)
                .map((v) => (
                  <option key={`${v.name}-${v.lang}`} value={v.name}>
                    {v.name} ({v.lang})
                  </option>
                ))}
            </select>
          </div>
        )}
        {voiceNotice && (
          <div
            role="status"
            className="mb-2.5 flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
          >
            <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <span>{voiceNotice}</span>
          </div>
        )}
        {error && (
          <div
            role="alert"
            className="mb-2.5 flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
          >
            <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        )}
        <form onSubmit={handleSubmit} className="flex items-center gap-2">
          <label htmlFor="ask-input" className="sr-only">
            Ask a question about the match
          </label>
          <input
            id="ask-input"
            type="text"
            maxLength={300}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={
              listening ? 'Listening… speak your question' : 'e.g. Who is the top scorer?'
            }
            className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus-visible:border-indigo-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/40"
          />
          <button
            type="button"
            onClick={handleToggleVoiceInput}
            aria-pressed={listening}
            aria-label={listening ? 'Stop voice input' : 'Ask with microphone'}
            title={
              speechSupported
                ? listening
                  ? 'Listening… click to stop'
                  : 'Ask by voice'
                : 'Voice input unsupported in this browser'
            }
            className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
              listening
                ? 'animate-pulse bg-rose-500 text-white'
                : speechSupported
                  ? 'border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-400 hover:text-white'
                  : 'border border-slate-800 bg-slate-950/60 text-slate-500'
            }`}
          >
            <MicIcon />
          </button>
          <button
            type="submit"
            disabled={asking || !question.trim()}
            aria-label="Ask question"
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-500 text-white transition hover:bg-indigo-400 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
          >
            <SendIcon />
          </button>
        </form>
      </div>
    </section>
  );
}
