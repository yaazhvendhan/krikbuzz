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
import { AlertIcon, HelpCircleIcon, MicIcon, SendIcon, SpeakerIcon } from './Icons.js';

interface AskPanelProps {
  matchId: string;
}

interface QaItem {
  id: number;
  question: string;
  answer: string;
  isRefusal: boolean;
}

const SUGGESTIONS = ['Top scorer?', 'Best bowler?', 'Last over runs?'] as const;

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
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const shouldAutoScrollRef = useRef(true);
  const speakEnabledRef = useRef(speakEnabled);
  speakEnabledRef.current = speakEnabled;
  const selectedVoiceRef = useRef(selectedVoice);
  selectedVoiceRef.current = selectedVoice;

  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) {
      return;
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    shouldAutoScrollRef.current = distanceFromBottom < 80;
  };

  useEffect(() => {
    if ((items.length > 0 || asking) && shouldAutoScrollRef.current) {
      endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [items.length, asking]);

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
    shouldAutoScrollRef.current = true;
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
      aria-label="Ask the Match analyst"
      className="flex min-h-0 flex-1 flex-col lg:h-[min(560px,calc(100dvh-14.5rem))]"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#E2E8F0] px-4 py-2.5">
        <h2 className="text-sm font-bold text-[#111827]">Ask the Match</h2>
        <button
          type="button"
          onClick={handleToggleSpeak}
          aria-pressed={speakEnabled}
          aria-label={speakEnabled ? 'Mute spoken answers' : 'Read answers aloud'}
          title={
            synthesisSupported
              ? speakEnabled
                ? 'Voice readout on'
                : 'Read answers aloud'
              : 'Speech synthesis unavailable'
          }
          className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009270] ${
            speakEnabled
              ? 'bg-emerald-50 text-[#007A5E] ring-1 ring-inset ring-emerald-200'
              : 'text-[#52606D] hover:bg-slate-100 hover:text-[#111827]'
          }`}
        >
          <SpeakerIcon className="h-3.5 w-3.5" />
          <span>{speakEnabled ? 'Voice On' : 'Voice'}</span>
        </button>
      </div>

      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-3"
      >
        {items.length === 0 && !asking ? (
          <div className="flex flex-col items-center justify-center py-10 text-center">
            <HelpCircleIcon className="h-7 w-7 text-slate-400" />
            <p className="mt-2 text-sm font-semibold text-[#111827]">Query live match statistics</p>
            <p className="mt-1 max-w-xs text-xs text-[#52606D]">
              Answers are grounded strictly in the stored match scorecard.
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => void submitQuestion(s)}
                  className="rounded-md border border-[#CBD5E1] bg-white px-3 py-1.5 text-xs font-medium text-[#334155] transition hover:border-[#009270] hover:bg-emerald-50 hover:text-[#007A5E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009270]"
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
                  <p className="max-w-[85%] rounded-lg bg-[#F1F5F9] px-3 py-2 text-sm font-medium text-[#111827]">
                    {item.question}
                  </p>
                </div>
                <div className="flex justify-start">
                  <p
                    className={`max-w-[90%] rounded-lg border px-3 py-2 text-sm leading-relaxed ${
                      item.isRefusal
                        ? 'border-amber-200 bg-amber-50 text-[#92400E]'
                        : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#111827]'
                    }`}
                  >
                    {item.answer}
                  </p>
                </div>
              </li>
            ))}
            {asking && (
              <li className="flex justify-start" aria-busy="true">
                <div className="flex items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs text-[#52606D]">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#009270]" />
                  Checking match data…
                </div>
              </li>
            )}
            <div ref={endRef} />
          </ul>
        )}
      </div>

      <div className="shrink-0 border-t border-[#E2E8F0] bg-[#F8FAFC] p-3">
        {speakEnabled && voices.length > 1 && (
          <div className="mb-2 flex items-center gap-2">
            <label htmlFor="ask-voice-select" className="shrink-0 text-[11px] text-[#52606D]">
              Voice
            </label>
            <select
              id="ask-voice-select"
              value={selectedVoice}
              onChange={(e) => {
                setSelectedVoice(e.target.value);
                speakText('Voice updated.', e.target.value);
              }}
              className="min-w-0 flex-1 rounded-md border border-[#CBD5E1] bg-white px-2 py-1 text-xs text-[#111827] focus-visible:border-[#009270] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009270]/25"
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
            className="mb-2 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-[#92400E]"
          >
            <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]" />
            <span>{voiceNotice}</span>
          </div>
        )}
        {error && (
          <div
            role="alert"
            className="mb-2 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-[#991B1B]"
          >
            <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-[#DC2626]" />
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
            placeholder={listening ? 'Listening… speak now' : 'Ask about runs, wickets, overs…'}
            className="flex-1 rounded-md border border-[#CBD5E1] bg-white px-3 py-2 text-sm text-[#111827] placeholder:text-slate-400 focus-visible:border-[#009270] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009270]/25"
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
            className={`inline-flex h-9.5 w-9.5 shrink-0 items-center justify-center rounded-md border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009270] ${
              listening
                ? 'animate-pulse border-[#DC2626] bg-[#DC2626] text-white'
                : speechSupported
                  ? 'border-[#CBD5E1] bg-white text-[#334155] hover:border-[#009270] hover:text-[#007A5E]'
                  : 'border-[#E2E8F0] bg-slate-50 text-slate-400'
            }`}
          >
            <MicIcon />
          </button>
          <button
            type="submit"
            disabled={asking || !question.trim()}
            aria-label="Ask question"
            className="inline-flex h-9.5 w-9.5 shrink-0 items-center justify-center rounded-md bg-[#009270] text-white transition hover:bg-[#007A5E] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009270]"
          >
            <SendIcon />
          </button>
        </form>
      </div>
    </section>
  );
}
