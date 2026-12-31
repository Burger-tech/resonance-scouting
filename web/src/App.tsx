import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Events } from "./pages/Events";
import { Strategy } from "./pages/Strategy";
import { scopeFeed, readPick, type Write } from "./lib/events";
import { usePractice } from "./lib/practice";
import { CommandPalette } from "./components/CommandPalette";
import { Icon } from "./components/icons";
import { AuthShell, Shell } from "./components/Shell";
import { SettingsLayout } from "./components/SettingsLayout";
import { Card, PageHeading, PrimaryButton, SecondaryButton, Skeleton } from "./components/ui";
import type { AppConfig } from "./lib/config";
import { CouchError, putDoc, upsertDoc, type Connection } from "./lib/couch";
import { dashboardUrl, navigate, useRoute } from "./lib/router";
import { settingsGroups, settingsPage } from "./lib/settingsPages";
import { loadSettings, saveSettings, type DashboardSettings } from "./lib/settings";
import { api, pendingInvite, type Session, type SessionResponse } from "./lib/session";
import { pluralize, summarizeMatches, teamRows } from "./lib/stats";
import { useHostedAuth } from "./lib/useAuth";
import { useCloud } from "./lib/useCloud";
import { useFresh } from "./lib/useFresh";
import { useMarks } from "./lib/marks";
import { useNow } from "./lib/useNow";
import { useOffline } from "./lib/offline";
import { useOutbox, type WriteTarget } from "./lib/useOutbox";
import { useReports, type FeedSource } from "./lib/useReports";
import { noGpu, scoutingMode, SETTINGS_ID } from "./lib/teamdocs";
import type { GpuSource, InsightsMode, MatchScoutingMode, RunnerCommand } from "./lib/types";
import { Account } from "./pages/Account";
import { HostedTbaSession } from "./lib/useOfficial";
import { AuthCallback, ForgotPassword, Login, ResetPassword, SignUp } from "./pages/Auth";
import { Gpu, type RunnerControl } from "./pages/Gpu";
import { InvitePage } from "./pages/Invite";
import { Matches } from "./pages/Matches";
import { Onboarding } from "./pages/Onboarding";
import { Overview } from "./pages/Overview";
import { Pit } from "./pages/Pit";
import { Scout } from "./pages/Scout";
import { Settings } from "./pages/Settings";
import { InsightsSettings } from "./pages/InsightsSettings";
import { needsSetup, Setup } from "./pages/Setup";
import { Teams } from "./pages/Teams";

export function App({ config }: { config: AppConfig }) {
  const route = useRoute();
  const now = useNow();
  const hosted = config.mode === "hosted";
  const [settings, setSettings] = useState<DashboardSettings>(() => loadSettings(config));
  const [paletteOpen, setPaletteOpen] = useState(false);
  const auth = useHostedAuth(hosted, config.authUrl);
  const { session, me } = auth;
  // Offline with the profile saved last time: the dashboard opens and scouting works; it signs back in by itself.
  const authOffline = hosted && auth.phase === "offline" && !!session && !!me?.team;
  const signedIn = (auth.phase === "signed-in" || authOffline) && !!session && !!me;
  // Things that only make sense with the auth service reachable (join requests, cloud GPUs).
  const liveSession = authOffline ? null : session;
  const teamDb = signedIn ? me.team?.db : undefined;

  const getToken = useCallback(
    (force: boolean) => {
      if (!session) return Promise.reject(new Error("Signed out"));
      return session.token(force);
    },
    [session],
  );

  // Demo data is for looking around before signing in; a signed-in user always sees their team.
  const demo = settings.source === "demo" && !(hosted && signedIn);
  const source: FeedSource = demo
    ? { kind: "demo" }
    : hosted
      ? teamDb
        ? { kind: "couch", url: config.couchUrl, db: teamDb, username: "", password: "", getToken }
        : { kind: "none" }
      : { kind: "couch", url: settings.url, db: settings.db, username: settings.username, password: settings.password };
  const raw = useReports(source, me?.user.id);
  const practice = usePractice();
  const [view, setView] = useState<{ scope?: string; event?: string }>({});
  const active = raw.settings?.activeEvent ?? "";
  const event = (view.scope === raw.scope ? view.event : undefined) ?? active;
  const feed = useMemo(() => practice.data ?? scopeFeed(raw, event), [practice.data, raw, event]);
  const archive = !practice.data && event !== active;
  const scope = JSON.stringify([feed.scope, feed.event]);
  /** What adding an event did. Events starts over once the new one is active, so it can't hold this itself. */
  const [added, setAdded] = useState("");
  const atEvents = route.name === "events" && !route.tab;
  useEffect(() => {
    if (atEvents) return () => setAdded("");
  }, [atEvents]);
  const [projector, project] = useState(false);
  useEffect(() => {
    const exit = (e: KeyboardEvent) => {
      if (e.key === "Escape") project(false);
    };
    document.body.classList.toggle("projector", projector);
    document.addEventListener("keydown", exit);
    return () => {
      document.body.classList.remove("projector");
      document.removeEventListener("keydown", exit);
    };
  }, [projector]);
  useEffect(() => {
    if (raw.settings?.color) document.documentElement.style.setProperty("--brand", raw.settings.color);
    return () => {
      document.documentElement.style.removeProperty("--brand");
    };
  }, [raw.settings?.color]);

  // Reports scouted on the dashboard go to the same database the feed reads.
  const writeUrl = source.kind === "couch" ? source.url.trim() : "";
  const writeDb = source.kind === "couch" ? source.db.trim() : "";
  const writeUser = source.kind === "couch" ? source.username : "";
  const writePass = source.kind === "couch" ? source.password : "";
  const writeToken = source.kind === "couch" ? source.getToken : undefined;
  const writeTarget = useMemo<WriteTarget | null>(() => {
    if (!writeUrl || !writeDb) return null;
    const conn = { url: writeUrl, db: writeDb, username: writeUser, password: writePass };
    // Runs a write with the current access token, refreshing it once if it has expired.
    const withAuth = async <T,>(write: (c: Connection) => Promise<T>): Promise<T> => {
      const attempt = async (force: boolean) => write({ ...conn, token: writeToken ? await writeToken(force) : undefined });
      try {
        try {
          return await attempt(false);
        } catch (err) {
          if (writeToken && (err as CouchError).status === 401) return await attempt(true);
          throw err;
        }
      } catch (err) {
        throw writeError(err as CouchError, hosted);
      }
    };
    return {
      key: `${writeUrl}|${writeDb}`,
      // A stalled PUT must not block the queue indefinitely. Retrying the same ID is safe.
      put: async (doc) => void (await withAuth((c) => putDoc(c, doc, AbortSignal.timeout?.(30_000)))),
      upsert: async (id, patch) => void (await withAuth((c) => upsertDoc(c, id, patch))),
    };
  }, [writeUrl, writeDb, writeUser, writePass, writeToken, hosted]);
  const queue = useOutbox(demo ? null : writeTarget);
  const outbox = practice.data ? practice.outbox : { ...queue, pending: queue.pending.filter((d) => (d.event ?? "") === event) };
  const marks = useMarks(demo ? null : writeTarget, raw.status === "live");
  const canSave = !!practice.data || (!archive && !demo && !!writeTarget && feed.loaded && ![401, 403].includes(feed.errorStatus ?? 0));
  const write: Write | undefined = practice.data
    ? async (id, change) => {
        practice.set((d) => {
          if (!d) return d;
          // Practice keeps the plan and picks in memory; a function patch works from them the same way.
          const current = id === "event-practice" ? (d.plan as Record<string, unknown> | undefined) : d.picks?.find((p) => "pick-" + p.event + "-" + p.team === id);
          const patch = typeof change === "function" ? change((current as Record<string, unknown> | undefined) ?? null) : change;
          if (id === "event-practice" && Array.isArray(patch.order) && d.plan) return { ...d, plan: { ...d.plan, order: patch.order } };
          const picks = d.picks ?? [];
          const p = readPick({ ...picks.find((p) => p.team === patch.team), ...patch });
          return p ? { ...d, picks: [...picks.filter((x) => x.team !== p.team), p] } : d;
        });
      }
    : raw.status === "live"
      ? writeTarget?.upsert
      : undefined;
  // Once signed in (or connected, self-hosted), keep the dashboard on this device so it opens offline.
  const offline = useOffline(!demo && !!writeTarget);
  const saveMode = useMemo(() => {
    if (demo || !writeTarget) return undefined;
    const by = hosted && signedIn ? me.user.name : "Dashboard";
    return (mode: MatchScoutingMode) => writeTarget.upsert(SETTINGS_ID, { matchScouting: mode, updatedAt: Date.now(), updatedBy: by });
  }, [demo, writeTarget, hosted, signedIn, me]);
  const saveGpuSource = useMemo(() => {
    if (demo || !writeTarget) return undefined;
    const by = hosted && signedIn ? me.user.name : "Dashboard";
    if (hosted) {
      if (!liveSession || me?.team?.role !== "admin") return undefined;
      const n = me.team.number;
      return async (gpuSource: GpuSource) => { await liveSession.api("POST", `/teams/${n}/insights`, { gpuSource }); };
    }
    return (source: GpuSource) => writeTarget.upsert(SETTINGS_ID, { gpuSource: source, gpuSourceAt: Date.now(), gpuSourceBy: by,
      ...(!noGpu(raw.settings?.aiInsightsSetup) && { aiInsights: false }) });
  }, [demo, writeTarget, hosted, signedIn, me, liveSession, raw.settings?.aiInsightsSetup]);
  const admin = hosted && signedIn && me.team?.role === "admin";
  const saveAiInsights = useMemo(() => {
    if (demo || !writeTarget || raw.status !== "live") return undefined;
    if (hosted) {
      if (!liveSession || me?.team?.role !== "admin") return undefined;
      const n = me.team.number;
      return async (enabled: boolean, setup?: InsightsMode, runner?: string, video?: GpuSource) => {
        await liveSession.api("POST", `/teams/${n}/insights`, { enabled, setup, runner, gpuSource: video });
      };
    }
    return (aiInsights: boolean, setup?: InsightsMode, _runner?: string, video?: GpuSource) => writeTarget.upsert(SETTINGS_ID, (current) => {
      const configured = current?.aiInsightsSetup === "hybrid" ? "cloud" : current?.aiInsightsSetup;
      if (aiInsights && !setup && !noGpu(configured) && (!configured || configured !== current?.gpuSource)) {
        throw Error("Complete AI insights setup first.");
      }
      const source = video ?? (noGpu(setup) ? undefined : setup === "hybrid" ? "cloud" : setup);
      return { aiInsights, ...(setup && { aiInsightsSetup: setup }), ...(source && { gpuSource: source, gpuSourceAt: Date.now(), gpuSourceBy: "Dashboard" }) };
    });
  }, [demo, writeTarget, raw.status, hosted, liveSession, me]);
  // The setup guide: finished (or dismissed) once for the whole team.
  const markSetupDone = useMemo(() => {
    if (demo || !writeTarget || !admin) return undefined;
    return () => writeTarget.upsert(SETTINGS_ID, { setupAt: Date.now(), setupBy: me.user.name });
  }, [demo, writeTarget, admin, me]);
  const [setupDismissed, setSetupDismissed] = useState(false);
  const runnerControl = useMemo<RunnerControl>(() => {
    const no = (blocked: string): RunnerControl => ({ blocked, send: () => Promise.reject(new Error(blocked)) });
    if (demo) return no("Demo data is on, so there's no runner to start.");
    if (hosted) {
      if (!signedIn || !session || !me.team) return no("Sign in to start or stop the runner.");
      if (me.team.role !== "admin") return no("Only team admins can start or stop the runner, since it rents GPUs.");
      const n = me.team.number;
      return { blocked: null, send: async (runner, command) => (await api.runnerCommand(session, n, runner, command)).command.id };
    }
    if (!writeTarget) return no("Connect a database in Settings to start or stop the runner.");
    // Self-hosted: anyone who can write the database can rent GPUs with it.
    return {
      blocked: null,
      send: async (runner: string, command: RunnerCommand) => {
        const id = Math.random().toString(36).slice(2, 12);
        const by = { id, requestedBy: "Dashboard", requestedAt: Date.now() };
        // Each in its own field, so a choice never replaces a Start the runner hasn't read yet.
        const change =
          command.action === "engine"
            ? { engine: { ...by, choice: command.engine } }
            : command.action === "camera"
              ? { camera: { ...by, fit: command.fit, approve: command.approve } }
              : { command: { ...command, ...by } };
        await writeTarget.upsert(`runner-${runner}`, { type: "runner", runner, ...change, updatedAt: Date.now() });
        return id;
      },
    };
  }, [demo, hosted, signedIn, session, me, writeTarget]);
  const cloud = useCloud(
    hosted,
    config.authUrl,
    liveSession,
    signedIn ? (me.team?.number ?? null) : null,
    signedIn && me.team?.role === "admin",
  );
  const cloudGpu = useMemo(() => {
    if (!hosted || demo || !cloud.info) return undefined;
    const no = (blocked: string): RunnerControl => ({ blocked, send: () => Promise.reject(new Error(blocked)) });
    let control: RunnerControl;
    if (!signedIn || !session || !me.team) control = no("Sign in to start cloud GPUs.");
    else if (me.team.role !== "admin")
      control = no("Only team admins can start or stop cloud GPUs, since they're billed to the team's RunPod account.");
    else if (cloud.keys && !cloud.keys.ready)
      control = no("Add the team's RunPod, Hugging Face and The Blue Alliance keys in Settings → AI insights → RunPod first.");
    else {
      const n = me.team.number;
      control = { blocked: null, send: async (runner, command) => (await api.runnerCommand(session, n, runner, command)).command.id };
    }
    return { info: cloud.info, control, prices: cloud.prices, pricesError: cloud.pricesError };
  }, [hosted, demo, cloud.info, cloud.keys, cloud.prices, cloud.pricesError, signedIn, session, me]);
  const requests = useJoinRequestCount(liveSession, signedIn && me.team?.role === "admin" ? me.team.number : null);
  const sourceKey = scope;
  const { fresh, unseen, clearUnseen } = useFresh(feed.reports, sourceKey, feed.loaded && feed.status !== "connecting");

  const teams = useMemo(() => teamRows(feed.reports), [feed.reports]);
  const mode = scoutingMode(feed.settings);
  const matches = useMemo(() => summarizeMatches(feed.reports), [feed.reports]);

  // Ctrl/⌘K or "/" opens search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = !!el && (["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || el.isContentEditable);
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !typing)) {
        e.preventDefault();
        setPaletteOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (unseen === 0) return;
    const t = setTimeout(clearUnseen, 10_000);
    return () => clearTimeout(t);
  }, [unseen, clearUnseen]);

  const updateSettings = (next: DashboardSettings) => {
    saveSettings(next);
    setSettings(next);
  };
  const setDemo = (on: boolean) => updateSettings({ ...settings, source: on ? "demo" : "couch" });

  const onSignedIn = (r: SessionResponse) => {
    auth.signIn(r);
    if (demo) updateSettings({ ...settings, source: "couch" });
    // Back to an invite link they opened before signing in.
    const invite = pendingInvite();
    navigate(invite ? { name: "invite", token: invite } : { name: "overview" }, { replace: true });
  };
  const signOut = () => {
    practice.set(undefined);
    auth.signOut();
    navigate({ name: "login" });
  };

  // Public site: everything before the dashboard (sign-in, OAuth return, joining a team).
  if (hosted) {
    if (route.name === "callback") {
      return (
        <AuthShell>
          <AuthCallback client={auth.client} code={route.code} error={route.error} onSignedIn={onSignedIn} />
        </AuthShell>
      );
    }
    // A reset link works whether or not this browser is signed in (it signs in as the account reset).
    if (route.name === "reset") {
      return (
        <AuthShell>
          <ResetPassword client={auth.client} token={route.token} onSignedIn={onSignedIn} />
        </AuthShell>
      );
    }
    if (route.name === "forgot" && !signedIn) {
      return (
        <AuthShell>
          <ForgotPassword client={auth.client} />
        </AuthShell>
      );
    }
    if (route.name === "invite") {
      const toAuth = (name: "login" | "signup") => () => {
        if (demo) setDemo(false);
        navigate({ name });
      };
      return (
        <AuthShell>
          {auth.phase === "loading" ? (
            <div className="auth-page" aria-busy="true">
              <Skeleton height={36} width="50%" />
              <Skeleton height={180} />
            </div>
          ) : (
            <InvitePage
              client={auth.client}
              token={route.token ?? ""}
              session={signedIn ? session : null}
              me={signedIn ? me : null}
              onSignIn={toAuth("login")}
              onSignUp={toAuth("signup")}
              onSignOut={signOut}
            />
          )}
        </AuthShell>
      );
    }
    if (!demo && auth.phase === "loading") {
      return (
        <AuthShell>
          <div className="auth-page" aria-busy="true">
            <Skeleton height={36} width="50%" />
            <Skeleton height={180} />
          </div>
        </AuthShell>
      );
    }
    if (!demo && auth.phase === "offline" && !authOffline) {
      return (
        <AuthShell>
          <div className="auth-page">
            <PageHeading title="Can't reach the sign-in server" />
            <Card>
              <div className="t-body c-silver">{auth.error}</div>
              <div style={{ display: "flex", gap: 10, marginTop: 14, flexWrap: "wrap" }}>
                <PrimaryButton onClick={auth.retry}>Try again</PrimaryButton>
                <SecondaryButton onClick={signOut}>Sign out</SecondaryButton>
              </div>
            </Card>
          </div>
        </AuthShell>
      );
    }
    if (!demo && !signedIn) {
      const props = { client: auth.client, onSignedIn, onDemo: () => setDemo(true), notice: auth.error };
      return <AuthShell>{route.name === "signup" ? <SignUp {...props} /> : <Login {...props} />}</AuthShell>;
    }
    if (signedIn && !me.team) {
      return (
        <AuthShell>
          <Onboarding session={session} me={me} onSignOut={signOut} />
        </AuthShell>
      );
    }
    if (!practice.data && signedIn && me.team && admin && route.name === "setup") {
      return (
        <AuthShell>
          <Setup
            session={session}
            me={{ ...me, team: me.team }}
            feed={feed}
            step={route.step}
            siteUrl={dashboardUrl()}
            cloud={cloud}
            onSaveMode={saveMode}
            onSaveAiInsights={saveAiInsights}
            onDone={markSetupDone}
          />
        </AuthShell>
      );
    }
  }

  const banner = practice.data ? null : bannerFor({
    route: route.name,
    hosted,
    demo,
    signedIn,
    offline: authOffline || ((feed.status === "error" || feed.status === "reconnecting") && feed.errorStatus === null && !navigatorOnline()),
    status: feed.status,
    errorStatus: feed.errorStatus,
    error: feed.error,
    requests: requests ?? 0,
    setupTeam: admin && !setupDismissed && needsSetup(feed) ? (me.team?.number ?? null) : null,
    dismissSetup: () => {
      setSetupDismissed(true);
      void markSetupDone?.().catch(() => {});
    },
    exitDemo: () => setDemo(false),
    signUp: () => {
      setDemo(false);
      navigate({ name: "signup" });
    },
    signOut,
  });

  const team = hosted ? (signedIn && me.team ? String(me.team.number) : undefined) : settings.teamNumber;
  // TBA through the auth service, with the team's saved key, as this user.
  const hostedTba = hosted && signedIn && me.team ? { session, team: me.team.number } : null;

  // Signed out on the public site there's nothing to set, so no sidebar.
  const settingsNav =
    hosted && !(signedIn && me.team) ? null : settingsGroups({ hosted, admin: !!admin, connected: !demo && settings.url.trim() !== "" });
  const settingsAt =
    settingsNav && route.name === "settings" ? settingsPage(settingsNav, route) : undefined;
  const insights = (
    <InsightsSettings
      key={raw.scope}
      feed={raw}
      hosted={hosted && signedIn && me.team ? { session, team: me.team.number, cloud, admin: !!admin } : undefined}
      local={!hosted && !demo && writeTarget ? settings : undefined}
      onSave={saveAiInsights}
      onSaveSource={saveGpuSource}
      control={runnerControl}
    />
  );

  return (
    <HostedTbaSession.Provider value={hostedTba}>
      <Shell
        route={route}
        status={feed.status}
        // Every event's waiting reports, and taken marks while offline: whoever switches events still has these to upload.
        pending={practice.data ? outbox.pending.length : queue.pending.length + (raw.status === "live" ? 0 : marks.waiting)}
        lastSync={feed.lastSync}
        now={now}
        team={team}
        aiOnly={mode === "ai"}
        counts={feed.loaded && mode !== "ai" ? { teams: teams.length, matches: matches.length } : undefined}
        account={hosted && signedIn ? { label: me.user.name, onSignOut: signOut } : undefined}
        settingsBadge={requests ?? undefined}
        onSearch={() => setPaletteOpen(true)}
        onPresent={() => project(true)}
      >
        {banner && (
          <div className="page" style={{ paddingBottom: 0 }}>
            <div className="banner" role="status">
              <div className="banner-main">
                <div className="t-title">{banner.title}</div>
                <div className="t-body-sm c-muted">{banner.body}</div>
              </div>
              {banner.action && <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>{banner.action}</div>}
            </div>
          </div>
        )}
        <main>
          <div className={`event-bar work ${(route.name === "scout" || route.name === "pit") && !archive && !practice.data ? "while-scouting" : ""}`}>
            <a href="#/events">
              {raw.settings?.brand || "Events"} · {feed.plan?.title || feed.event || "Unassigned"}
            </a>
            {archive && <button onClick={() => setView({})}>History · Return to active</button>}
            {practice.data && <button onClick={practice.toggle}>End practice · Local only</button>}
            {feed.snapshotAt && <small>Offline copy · {new Date(feed.snapshotAt).toLocaleString()}</small>}
            <button className="present" onClick={() => project(!projector)}>{projector ? "Exit presentation" : "Present"}</button>
          </div>
          {route.name === "events" && (
            <Events
              key={scope}
              tab={route.tab}
              raw={raw}
              feed={feed}
              write={write}
              admin={!hosted || !!admin}
              view={(v) => {
                setAdded("");
                setView({ scope: raw.scope, event: v });
              }}
              added={added}
              onAdded={setAdded}
              practice={!!practice.data}
              toggle={practice.toggle}
              now={now}
              outbox={outbox}
              by={me?.user.name || "Dashboard"}
              team={team ?? ""}
              correct={!archive && !practice.data && (!hosted || admin) ? write : undefined}
            />
          )}
          {route.name === "strategy" && <Strategy key={scope} tab={route.tab} feed={feed} team={team ?? ""} write={archive ? undefined : write} marks={canSave && !practice.data ? marks : undefined} />}
          {(route.name === "overview" ||
            route.name === "login" ||
            route.name === "signup" ||
            route.name === "forgot" ||
            route.name === "callback" ||
            route.name === "setup" ||
            route.name === "invite") && (
            <Overview feed={feed} teams={teams} matches={matches} fresh={fresh} now={now} hosted={hosted} mode={mode} team={team ?? ""} />
          )}
          {route.name === "teams" && <Teams feed={feed} teams={teams} team={route.team} now={now} mode={mode} />}
          {route.name === "matches" && <Matches feed={feed} teams={teams} match={route.match} fresh={fresh} now={now} team={team ?? ""} />}
          {route.name === "scout" && (
            <Scout
              key={scope + JSON.stringify(route)}
              feed={feed}
              fix={!archive && !practice.data && !demo ? writeTarget?.upsert : undefined}
              outbox={outbox}
              canSave={canSave}
              blocked={
                archive ? (
                  "Viewing history. Return to the active event to scout."
                ) : !feed.loaded ? (
                  "Loading event…"
                ) : demo ? (
                  <>
                    <div className="t-title">Demo data is on, so reports aren't saved</div>
                    <div className="t-body-sm c-muted">
                      {hosted ? (
                        "Sign in and join your team to save reports."
                      ) : (
                        <>
                          Connect your team’s database in{" "}
                          <a className="text-link" href="#/settings">
                            Settings
                          </a>{" "}
                          to save reports.
                        </>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <div className="t-title">Connect a database to save reports</div>
                    <div className="t-body-sm c-muted">Set the stands database in Settings first.</div>
                  </>
                )
              }
              destination={
                practice.data
                  ? "this practice session"
                  : hosted && signedIn && me.team
                    ? `team ${me.team.number}'s database`
                    : `the "${writeDb}" database`
              }
              scoutingTeam={team ?? ""}
              accountName={signedIn ? me.user.name : undefined}
              prefill={{ match: route.match, team: route.team }}
              now={now}
            />
          )}
          {route.name === "pit" && (
            <Pit
              key={scope + JSON.stringify(route)}
              feed={feed}
              outbox={outbox}
              canSave={canSave}
              blocked={
                archive ? (
                  "Viewing history. Return to the active event to scout."
                ) : !feed.loaded ? (
                  "Loading event…"
                ) : (
                  <div className="t-title">
                    {demo ? "Demo data is on, so pit reports aren't saved" : "Connect a database in Settings to save pit reports"}
                  </div>
                )
              }
              destination={
                practice.data
                  ? "this practice session"
                  : hosted && signedIn && me.team
                    ? `team ${me.team.number}'s database`
                    : `the "${writeDb}" database`
              }
              scoutingTeam={team ?? ""}
              accountName={signedIn ? me.user.name : undefined}
              team={route.team}
              teams={teams}
              now={now}
            />
          )}
          {practice.data && (route.name==="ai"||route.name==="settings") && <div className="page"><Card>End practice to manage the live team or its GPUs.</Card></div>}
          {!practice.data && route.name === "ai" && <Gpu feed={raw} viewing={event} hosted={hosted} control={runnerControl} cloud={cloudGpu} />}
          {!practice.data && route.name === "settings" &&
            (settingsNav ? (
              <SettingsLayout
                groups={settingsNav}
                page={settingsAt!}
                requests={requests ?? 0}
                account={signedIn ? { label: me.user.name, onSignOut: signOut } : undefined}
              >
                {settingsAt === "ai-insights" ? (
                  insights
                ) : signedIn && me.team ? (
                  <Account
                    page={settingsAt}
                    session={session}
                    me={{ ...me, team: me.team }}
                    feed={feed}
                    couchUrl={config.couchUrl}
                    onSignOut={signOut}
                    onSaveMode={saveMode}
                    cloud={cloud}
                    offline={offline}
                    onNewSession={auth.signIn}
                    discordResult={route.discord}
                  />
                ) : (
                  <Settings page={settingsAt} settings={settings} feed={feed} onSave={updateSettings} onSaveMode={saveMode} now={now} offline={offline} />
                )}
              </SettingsLayout>
            ) : route.page === "ai-insights" ? (
              insights
            ) : (
              <div className="page narrow">
                <div className="banner">
                  <div className="banner-main">
                    <div className="t-title">Not signed in</div>
                    <div className="t-body-sm c-muted">You're viewing demo data.</div>
                  </div>
                  <PrimaryButton
                    onClick={() => {
                      setDemo(false);
                      navigate({ name: "login" });
                    }}
                  >
                    Sign in
                  </PrimaryButton>
                </div>
              </div>
            ))}
        </main>

        <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} teams={teams} matches={matches} settings={settingsNav ?? undefined} />

        {unseen > 0 && (
          <div className="toast" role="status" aria-live="polite">
            <span className="dot pulse" style={{ background: "var(--success)" }} />
            <span className="t-label-lg">{pluralize(unseen, "new report")}</span>
            <a className="text-action" href="#/overview" onClick={clearUnseen}>
              View
            </a>
            <button
              type="button"
              className="icon-btn toast-dismiss"
              aria-label="Dismiss"
              onClick={clearUnseen}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        )}
      </Shell>
    </HostedTbaSession.Provider>
  );
}

/** Turns a failed report upload into something a scout can act on. Keeps the status (409 = already saved). */
function writeError(err: CouchError, hosted: boolean): CouchError {
  let message = err.message || "Upload failed.";
  if (err.status === undefined) message = "Can't reach the database right now.";
  else if (err.status === 401)
    message = hosted ? "Your sign-in expired. Sign out and back in." : "CouchDB rejected the username or password in Settings.";
  else if (err.status === 403)
    message = hosted
      ? "Your account can't add reports to this team's database yet."
      : "The server refused the report. On a self-hosted install, re-run the installer to update it (older versions were read-only).";
  return new CouchError(message, err.status);
}

function bannerFor(o: {
  route: string;
  hosted: boolean;
  demo: boolean;
  signedIn: boolean;
  /** No connection: scouting still works and uploads later. */
  offline: boolean;
  status: string;
  errorStatus: number | null;
  error: string | null;
  /** Pending join requests (team admins only). */
  requests: number;
  /** A new team whose admin hasn't been through the setup guide. */
  setupTeam: number | null;
  dismissSetup: () => void;
  exitDemo: () => void;
  signUp: () => void;
  signOut: () => void;
}): { title: string; body: ReactNode; action: ReactNode } | null {
  if (o.route === "settings" || (o.route === "overview" && o.status === "unconfigured")) return null;
  if (o.offline && !o.demo) {
    return {
      title: "You're offline",
      body: "Scouting and marking taken teams still work: they're saved in this browser and upload by themselves once you're back online.",
      action: null,
    };
  }
  if (o.route === "scout" && o.status !== "error" && o.status !== "unconfigured") return null;
  if (o.hosted && o.demo && !o.signedIn) {
    return {
      title: "You're exploring demo data",
      body: "Sign in to see your own team's scouting reports.",
      action: (
        <>
          <SecondaryButton onClick={o.exitDemo}>Exit demo</SecondaryButton>
          <PrimaryButton onClick={o.signUp}>Create account</PrimaryButton>
        </>
      ),
    };
  }
  if (o.hosted && o.status === "error" && o.errorStatus === 404) {
    return {
      title: "Your team's database is missing",
      body: "It's created when the team is set up. Ask the site admin to check the server.",
      action: null,
    };
  }
  if (o.hosted && o.status === "error" && (o.errorStatus === 401 || o.errorStatus === 403)) {
    return {
      title: "The database didn't accept your sign-in",
      body: "This usually clears up in a few seconds. If it doesn't, sign out and back in.",
      action: <SecondaryButton onClick={o.signOut}>Sign out</SecondaryButton>,
    };
  }
  if (o.status === "unconfigured" || o.status === "error") {
    return {
      title: o.status === "unconfigured" ? "Connect the stands database" : "Can't reach the database",
      body: o.status === "unconfigured" ? "Point the dashboard at the CouchDB server the tablets sync into, or load demo data." : o.error,
      action: <PrimaryButton href="#/settings">Settings</PrimaryButton>,
    };
  }
  if (o.hosted && o.requests > 0) {
    return {
      title: `${pluralize(o.requests, "person", "people")} asking to join your team`,
      body: "Approve or deny them in Settings.",
      action: <PrimaryButton href="#/settings/members">Review</PrimaryButton>,
    };
  }
  if (o.setupTeam !== null && o.route === "overview") {
    return {
      title: `Finish setting up FRC ${o.setupTeam}`,
      body: "Choose how you scout, get the tablets connected and invite your team. It takes a few minutes.",
      action: (
        <>
          <SecondaryButton onClick={o.dismissSetup}>Dismiss</SecondaryButton>
          <PrimaryButton href="#/setup">Continue setup</PrimaryButton>
        </>
      ),
    };
  }
  return null;
}

const REQUEST_POLL_MS = 60_000;

/** For team admins: how many join requests are waiting. Null for everyone else. */
function useJoinRequestCount(session: Session | null, adminOf: number | null): number | null {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    if (!session || adminOf === null) {
      setCount(null);
      return;
    }
    let live = true;
    const load = () =>
      api.members(session, adminOf).then(
        (r) => live && setCount(r.requests.length),
        () => {},
      );
    void load();
    const t = setInterval(load, REQUEST_POLL_MS);
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      live = false;
      clearInterval(t);
      window.removeEventListener("focus", onFocus);
    };
  }, [session, adminOf]);
  return count;
}

function navigatorOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}
