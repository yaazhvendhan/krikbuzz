import type {
  AuthResponse,
  BallPayload,
  ChatMessage,
  InningsSummaryFrame,
  LeaderboardEntry,
  MatchSummary,
  SimulateBallRequest,
  WsServerFrame,
} from '@krikbuzz/shared';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { AskPanel } from './components/AskPanel.js';
import { AuthModal } from './components/AuthModal.js';
import { ChatPanel } from './components/ChatPanel.js';
import { ChatIcon, HelpCircleIcon, LivePulseIcon, TrophyIcon } from './components/Icons.js';
import { LiveFeed } from './components/LiveFeed.js';
import { PredictPanel } from './components/PredictPanel.js';
import { ScoreboardHeader } from './components/ScoreboardHeader.js';
import {
  ApiError,
  fetchBalls,
  fetchChatHistory,
  fetchLeaderboard,
  fetchMatches,
  simulateDelivery,
} from './lib/api.js';
import {
  formatBallAnnouncement,
  formatRelativeTime,
  formatWicketType,
  loadStoredAuth,
  saveStoredAuth,
} from './lib/ballFormat.js';
import { enableWicketPushAlerts } from './lib/pushClient.js';
import { loadCachedScorecard, saveCachedScorecard } from './lib/scorecardCache.js';
import {
  patchBallCommentary,
  ResilientWsClient,
  upsertBallSorted,
  type ConnectionStatus,
} from './lib/wsClient.js';

const DEMO_MATCH_ID = 'demo';

type TabId = 'live' | 'predict' | 'chat' | 'ask';
type DesktopTabId = Exclude<TabId, 'live'>;

const MOBILE_TABS: ReadonlyArray<{ id: TabId; label: string; icon: ReactNode }> = [
  { id: 'live', label: 'Live', icon: <LivePulseIcon className="h-4 w-4" /> },
  { id: 'predict', label: 'Predict', icon: <TrophyIcon className="h-4 w-4" /> },
  { id: 'chat', label: 'Chat', icon: <ChatIcon className="h-4 w-4" /> },
  { id: 'ask', label: 'Ask', icon: <HelpCircleIcon className="h-4 w-4" /> },
];

const DESKTOP_SIDE_TABS: ReadonlyArray<{ id: DesktopTabId; label: string; icon: ReactNode }> = [
  { id: 'predict', label: 'Predict', icon: <TrophyIcon className="h-4 w-4" /> },
  { id: 'chat', label: 'Chat', icon: <ChatIcon className="h-4 w-4" /> },
  { id: 'ask', label: 'Ask', icon: <HelpCircleIcon className="h-4 w-4" /> },
];

function appendUniqueChat(prev: ChatMessage[], incoming: ChatMessage): ChatMessage[] {
  if (prev.some((m) => m.id === incoming.id)) {
    return prev;
  }
  return [...prev, incoming];
}

export function App() {
  const [auth, setAuth] = useState<AuthResponse | null>(() => loadStoredAuth());
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const [activeTab, setActiveTab] = useState<TabId>('live');
  const [desktopSideTab, setDesktopSideTab] = useState<DesktopTabId>('predict');

  const [match, setMatch] = useState<MatchSummary | null>(null);
  const [balls, setBalls] = useState<BallPayload[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [inningsSummary, setInningsSummary] = useState<InningsSummaryFrame | null>(null);

  const [initialLoading, setInitialLoading] = useState(true);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [leaderboardLoading, setLeaderboardLoading] = useState(true);
  const [leaderboardError, setLeaderboardError] = useState<string | null>(null);
  const [chatLoading, setChatLoading] = useState(true);
  const [chatError, setChatError] = useState<string | null>(null);

  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('connecting');
  const [simulating, setSimulating] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const [servingCachedAt, setServingCachedAt] = useState<string | null>(null);
  const [alertsEnabled, setAlertsEnabled] = useState(false);
  const [alertsBusy, setAlertsBusy] = useState(false);

  const wsClientRef = useRef<ResilientWsClient | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    setAnnouncement(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 3200);
  }, []);

  const loadLeaderboard = useCallback(async () => {
    setLeaderboardLoading(true);
    setLeaderboardError(null);
    try {
      const rows = await fetchLeaderboard(DEMO_MATCH_ID);
      setLeaderboard(rows);
    } catch (err) {
      setLeaderboardError(err instanceof ApiError ? err.message : 'Failed to load leaderboard');
    } finally {
      setLeaderboardLoading(false);
    }
  }, []);

  const loadChat = useCallback(async () => {
    setChatLoading(true);
    setChatError(null);
    try {
      const rows = await fetchChatHistory(DEMO_MATCH_ID, 50);
      setChatMessages(rows);
    } catch (err) {
      setChatError(err instanceof ApiError ? err.message : 'Failed to load chat history');
    } finally {
      setChatLoading(false);
    }
  }, []);

  const loadInitialMatchState = useCallback(async () => {
    setInitialLoading(true);
    setFeedError(null);
    try {
      const [matches, initialBalls] = await Promise.all([
        fetchMatches(),
        fetchBalls(DEMO_MATCH_ID, 0),
      ]);
      const demo = matches.find((m) => m.id === DEMO_MATCH_ID) ?? matches[0] ?? null;
      setMatch(demo);
      setBalls((prev) => {
        let next = prev;
        for (const ball of initialBalls) {
          next = upsertBallSorted(next, ball);
        }
        return next;
      });
      setServingCachedAt(null);
      if (demo) {
        saveCachedScorecard(demo, initialBalls);
      }
      const maxSeq = initialBalls.at(-1)?.seq ?? demo?.latestSeq ?? 0;
      wsClientRef.current?.updateLastSeq(maxSeq);
    } catch (err) {
      const cached = loadCachedScorecard();
      if (cached) {
        setMatch(cached.match);
        setBalls(cached.balls);
        setServingCachedAt(cached.cachedAt);
        const cachedMaxSeq = cached.balls.at(-1)?.seq ?? cached.match.latestSeq ?? 0;
        wsClientRef.current?.updateLastSeq(cachedMaxSeq);
      }
      setFeedError(
        cached
          ? null
          : err instanceof ApiError
            ? err.message
            : 'Unable to connect to live match feed.',
      );
    } finally {
      setInitialLoading(false);
    }
  }, []);

  const handleWsFrame = useCallback(
    (frame: WsServerFrame) => {
      switch (frame.type) {
        case 'ball': {
          setBalls((prev) => {
            const prevMax = prev.at(-1)?.seq ?? 0;
            // Self-heal any missed seq gap (e.g., transient tab sleep or HTTP/WS race)
            if (prevMax > 0 && frame.seq > prevMax + 1) {
              void fetchBalls(DEMO_MATCH_ID, prevMax)
                .then((missing) => {
                  if (missing.length === 0) return;
                  setBalls((current) => {
                    let next = current;
                    for (const b of missing) {
                      next = upsertBallSorted(next, b);
                    }
                    return next;
                  });
                })
                .catch(() => {
                  // Next reconnect will replay any missing seqs
                });
            }
            return upsertBallSorted(prev, frame);
          });
          setMatch((prev) => {
            if (!prev) {
              return prev;
            }
            return {
              ...prev,
              currentCycle: frame.cycleId,
              currentInnings: frame.innings,
              scoreboard: frame.scoreboard,
              latestSeq: Math.max(prev.latestSeq, frame.seq),
              status:
                frame.innings === 2 &&
                (frame.scoreboard.wickets >= 10 ||
                  (frame.scoreboard.target !== null &&
                    frame.scoreboard.runs >= frame.scoreboard.target))
                  ? 'completed'
                  : 'live',
            };
          });
          setAnnouncement(formatBallAnnouncement(frame));
          if (frame.isWicket) {
            showToast(`WICKET! ${frame.batter} out (${formatWicketType(frame.wicketType)})`);
          }
          break;
        }
        case 'commentary': {
          setBalls((prev) => patchBallCommentary(prev, frame.seq, frame.commentary));
          break;
        }
        case 'chat': {
          const message: ChatMessage = {
            id: frame.id,
            matchId: frame.matchId,
            userId: frame.userId,
            userName: frame.userName,
            text: frame.text,
            createdAt: frame.createdAt,
          };
          setChatMessages((prev) => appendUniqueChat(prev, message));
          break;
        }
        case 'leaderboard_update': {
          void loadLeaderboard();
          showToast(`Over ${frame.over} scored — leaderboard updated!`);
          break;
        }
        case 'innings_summary': {
          setInningsSummary(frame);
          showToast(`Innings ${frame.innings} summary is ready.`);
          break;
        }
        case 'match_reset': {
          setInningsSummary(null);
          setMatch((prev) =>
            prev
              ? {
                  ...prev,
                  status: 'live',
                  currentCycle: frame.cycleId,
                  currentInnings: 1,
                  scoreboard: { runs: 0, wickets: 0, overs: '0.0', runRate: 0, target: null },
                }
              : prev,
          );
          showToast('New match started');
          break;
        }
      }
    },
    [loadLeaderboard, showToast],
  );

  useEffect(() => {
    void loadInitialMatchState();
    void loadLeaderboard();
    void loadChat();

    const client = new ResilientWsClient({
      matchId: DEMO_MATCH_ID,
      initialSince: 0,
      onFrame: handleWsFrame,
      onStatusChange: setConnectionStatus,
    });
    wsClientRef.current = client;
    client.connect();

    const onOnline = () => client.handleOnline();
    const onOffline = () => client.handleOffline();
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      client.disconnect();
      wsClientRef.current = null;
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, [handleWsFrame, loadChat, loadInitialMatchState, loadLeaderboard]);

  useEffect(() => {
    if (match && connectionStatus !== 'offline' && !servingCachedAt) {
      saveCachedScorecard(match, balls);
    }
  }, [match, balls, connectionStatus, servingCachedAt]);

  useEffect(() => {
    if (connectionStatus === 'live') {
      setServingCachedAt(null);
      // Backfill any async commentary patches missed while reconnecting
      void fetchBalls(DEMO_MATCH_ID, 0)
        .then((fresh) => {
          setBalls((prev) => {
            let next = prev;
            for (const b of fresh) {
              next = upsertBallSorted(next, b);
            }
            return next;
          });
        })
        .catch(() => {
          // Non-fatal; WS stays active
        });
    }
  }, [connectionStatus]);

  const handleEnableAlerts = useCallback(async () => {
    setAlertsBusy(true);
    try {
      const result = await enableWicketPushAlerts(DEMO_MATCH_ID, auth?.token ?? null);
      if (result.status === 'enabled') {
        setAlertsEnabled(true);
        showToast('Wicket push alerts enabled!');
      } else {
        showToast(result.message);
      }
    } finally {
      setAlertsBusy(false);
    }
  }, [auth?.token, showToast]);

  const currentCycleBalls = useMemo(() => {
    if (!match) {
      return balls;
    }
    return balls.filter((b) => b.cycleId === match.currentCycle);
  }, [balls, match]);

  const recentOverBalls = useMemo(() => {
    if (!match) {
      return [];
    }
    const innBalls = currentCycleBalls.filter((b) => b.innings === match.currentInnings);
    const lastOver = innBalls.at(-1)?.over;
    if (!lastOver) {
      return [];
    }
    return innBalls.filter((b) => b.over === lastOver);
  }, [currentCycleBalls, match]);

  const handleAuthenticated = useCallback(
    (nextAuth: AuthResponse) => {
      setAuth(nextAuth);
      saveStoredAuth(nextAuth);
      showToast(`Signed in as ${nextAuth.user.name}`);
    },
    [showToast],
  );

  const handleLogout = useCallback(() => {
    setAuth(null);
    saveStoredAuth(null);
    showToast('Signed out');
  }, [showToast]);

  const handleSimulate = useCallback(
    async (override?: SimulateBallRequest) => {
      if (!auth?.token) {
        setAuthModalOpen(true);
        return;
      }
      setSimulating(true);
      try {
        const ball = await simulateDelivery(DEMO_MATCH_ID, auth.token, override);
        handleWsFrame(ball);
      } catch (err) {
        showToast(err instanceof ApiError ? err.message : 'Simulation failed');
      } finally {
        setSimulating(false);
      }
    },
    [auth?.token, handleWsFrame, showToast],
  );

  const handleTabKeyDown = <T extends string>(
    event: KeyboardEvent<HTMLButtonElement>,
    tabs: ReadonlyArray<{ id: T }>,
    current: T,
    select: (id: T) => void,
  ) => {
    const idx = tabs.findIndex((t) => t.id === current);
    if (idx === -1) {
      return;
    }
    let nextIdx: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIdx = (idx + 1) % tabs.length;
    } else if (event.key === 'ArrowLeft') {
      nextIdx = (idx - 1 + tabs.length) % tabs.length;
    } else if (event.key === 'Home') {
      nextIdx = 0;
    } else if (event.key === 'End') {
      nextIdx = tabs.length - 1;
    }
    if (nextIdx !== null) {
      event.preventDefault();
      const target = tabs[nextIdx];
      if (target) {
        select(target.id);
      }
    }
  };

  const renderSideContent = (tab: DesktopTabId) => {
    if (tab === 'predict') {
      return (
        <PredictPanel
          matchId={DEMO_MATCH_ID}
          match={match}
          balls={currentCycleBalls}
          user={auth?.user ?? null}
          token={auth?.token ?? null}
          leaderboard={leaderboard}
          leaderboardLoading={leaderboardLoading}
          leaderboardError={leaderboardError}
          onRequireAuth={() => setAuthModalOpen(true)}
          onPredictionSubmitted={() => void loadLeaderboard()}
          onRetryLeaderboard={() => void loadLeaderboard()}
        />
      );
    }
    if (tab === 'chat') {
      return (
        <ChatPanel
          matchId={DEMO_MATCH_ID}
          messages={chatMessages}
          loading={chatLoading}
          error={chatError}
          user={auth?.user ?? null}
          token={auth?.token ?? null}
          onRequireAuth={() => setAuthModalOpen(true)}
          onMessageSent={(msg) => setChatMessages((prev) => appendUniqueChat(prev, msg))}
          onRetry={() => void loadChat()}
        />
      );
    }
    return <AskPanel matchId={DEMO_MATCH_ID} />;
  };

  const isMobileFullHeightTab = activeTab === 'chat' || activeTab === 'ask';

  return (
    <div
      className={
        isMobileFullHeightTab
          ? 'flex h-dvh flex-col overflow-hidden bg-[#F2F4F7] text-[#111827] lg:block lg:h-auto lg:min-h-screen lg:overflow-visible'
          : 'min-h-screen bg-[#F2F4F7] text-[#111827]'
      }
    >
      {/* Screen-reader live region for scoreboard updates and notifications */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      <ScoreboardHeader
        match={match}
        loading={initialLoading}
        recentOverBalls={recentOverBalls}
        connectionStatus={connectionStatus}
        user={auth?.user ?? null}
        simulating={simulating}
        alertsEnabled={alertsEnabled}
        alertsBusy={alertsBusy}
        onEnableAlerts={() => void handleEnableAlerts()}
        onOpenAuth={() => setAuthModalOpen(true)}
        onLogout={handleLogout}
        onSimulate={(override) => void handleSimulate(override)}
      />

      {(connectionStatus === 'offline' || servingCachedAt) && (
        <div
          role="status"
          aria-live="polite"
          className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-center text-xs font-medium text-[#92400E]"
        >
          Offline — showing cached scorecard
          {servingCachedAt ? ` (updated ${formatRelativeTime(servingCachedAt)})` : ''}
        </div>
      )}

      {/* Floating toast notification docked safely away from scoreboard ticker */}
      {toast && (
        <div
          role="status"
          className="animate-fade-in fixed bottom-20 left-1/2 z-50 w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-md border border-[#009270]/30 bg-[#111827] px-3.5 py-2 text-xs font-semibold text-white shadow-lg lg:bottom-5 lg:left-auto lg:right-5 lg:translate-x-0"
        >
          {toast}
        </div>
      )}

      <main
        className={
          isMobileFullHeightTab
            ? 'mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col px-3 pb-[calc(3.75rem+env(safe-area-inset-bottom))] pt-2.5 lg:block lg:px-4 lg:pb-10 lg:pt-5'
            : 'mx-auto max-w-6xl px-4 pb-20 pt-4 lg:pb-10 lg:pt-5'
        }
      >
        {/* Desktop split-pane layout */}
        <div className="hidden lg:grid lg:grid-cols-12 lg:gap-5">
          <div className="lg:col-span-7">
            <LiveFeed
              balls={currentCycleBalls}
              loading={initialLoading}
              error={feedError}
              inningsSummary={inningsSummary}
              onRetry={() => void loadInitialMatchState()}
            />
          </div>

          <aside className="lg:col-span-5">
            <div className="sticky top-36 overflow-hidden rounded-lg border border-[#E2E8F0] bg-white">
              <div
                role="tablist"
                aria-label="Match tools"
                className="grid grid-cols-3 border-b border-[#E2E8F0] bg-white"
              >
                {DESKTOP_SIDE_TABS.map((tab) => {
                  const active = desktopSideTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setDesktopSideTab(tab.id)}
                      onKeyDown={(e) =>
                        handleTabKeyDown(e, DESKTOP_SIDE_TABS, desktopSideTab, setDesktopSideTab)
                      }
                      className={`inline-flex items-center justify-center gap-1.5 border-b-2 px-3 py-2.5 text-xs font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#009270] ${
                        active
                          ? 'border-[#009270] text-[#007A5E]'
                          : 'border-transparent text-[#52606D] hover:bg-[#F8FAFC] hover:text-[#111827]'
                      }`}
                    >
                      {tab.icon}
                      <span>{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              <div role="tabpanel" aria-label={desktopSideTab}>
                {renderSideContent(desktopSideTab)}
              </div>
            </div>
          </aside>
        </div>

        {/* Mobile single-column active tab layout */}
        <div
          className={isMobileFullHeightTab ? 'flex min-h-0 flex-1 flex-col lg:hidden' : 'lg:hidden'}
          role="tabpanel"
          aria-label={activeTab}
        >
          {activeTab === 'live' ? (
            <LiveFeed
              balls={currentCycleBalls}
              loading={initialLoading}
              error={feedError}
              inningsSummary={inningsSummary}
              onRetry={() => void loadInitialMatchState()}
            />
          ) : (
            <div
              className={
                isMobileFullHeightTab
                  ? 'flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-[#E2E8F0] bg-white'
                  : 'overflow-hidden rounded-lg border border-[#E2E8F0] bg-white'
              }
            >
              {renderSideContent(activeTab)}
            </div>
          )}
        </div>
      </main>

      {/* Mobile sticky bottom tab navigation */}
      <nav
        aria-label="Primary navigation"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-[#E2E8F0] bg-white pb-[env(safe-area-inset-bottom)] lg:hidden"
      >
        <div role="tablist" aria-label="Match views" className="mx-auto grid max-w-md grid-cols-4">
          {MOBILE_TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, MOBILE_TABS, activeTab, setActiveTab)}
                className={`flex flex-col items-center gap-1 border-t-2 px-2 py-2 text-[11px] font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#009270] ${
                  active
                    ? 'border-[#009270] text-[#009270]'
                    : 'border-transparent text-[#52606D] hover:text-[#111827]'
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <AuthModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={handleAuthenticated}
      />
    </div>
  );
}
