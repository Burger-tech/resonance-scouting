import { useEffect, useMemo, useState, type ReactNode } from "react";
import { CommandPalette } from "./components/CommandPalette";
import { Icon } from "./components/icons";
import { AuthShell, Shell } from "./components/Shell";
import { PrimaryButton, SecondaryButton } from "./components/ui";
import { clearSession, loadSession, saveSession, userDbName, type TeamSession } from "./lib/auth";
import type { AppConfig } from "./lib/config";
import { navigate, useRoute } from "./lib/router";
import { loadSettings, saveSettings, type DashboardSettings } from "./lib/settings";
import { pluralize, summarizeMatches, teamRows } from "./lib/stats";
import { useFresh } from "./lib/useFresh";
import { useNow } from "./lib/useNow";
import { useReports, type FeedSource } from "./lib/useReports";
import { Account } from "./pages/Account";
import { Login, SignUp } from "./pages/Auth";
import { Matches } from "./pages/Matches";
import { Overview } from "./pages/Overview";
import { Pit } from "./pages/Pit";
import { Settings } from "./pages/Settings";
import { Teams } from "./pages/Teams";

export function App({ config }: { config: AppConfig }) {
  const route = useRoute();
  const now = useNow();
  const hosted = config.mode === "hosted";
  const [settings, setSettings] = useState<DashboardSettings>(() => loadSettings(config));
  const [session, setSession] = useState<TeamSession | null>(() => (hosted ? loadSession() : null));
  const [remember, setRemember] = useState(() => (hosted ? (loadSession()?.remember ?? false) : false));
  const [paletteOpen, setPaletteOpen] = useState(false);

  const demo = settings.source === "demo";
  const source: FeedSource = demo
    ? { kind: "demo" }
    : hosted
      ? session
        ? { kind: "couch", url: config.couchUrl, db: userDbName(session.username), username: session.username, password: session.password }
        : { kind: "none" }
      : { kind: "couch", url: settings.url, db: settings.db, username: settings.username, password: settings.password };
  const feed = useReports(source);
  const sourceKey = source.kind === "couch" ? `${source.url}|${source.db}|${source.username}` : source.kind;
  const { fresh, unseen, clearUnseen } = useFresh(feed.reports, sourceKey, feed.loaded && feed.status !== "connecting");

  const teams = useMemo(() => teamRows(feed.reports), [feed.reports]);
  const matches = useMemo(() => summarizeMatches(feed.reports), [feed.reports]);

  // Ctrl/⌘K or "/" opens search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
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

  const signedIn = (s: TeamSession, keep: boolean) => {
    saveSession(s, keep);
    setSession(s);
    setRemember(keep);
    if (demo) updateSettings({ ...settings, source: "couch" });
    navigate({ name: "overview" });
  };
  const sessionChanged = (s: TeamSession) => {
    saveSession(s, remember);
    setSession(s);
  };
  const signOut = () => {
    clearSession();
    setSession(null);
    navigate({ name: "login" });
  };

  // Public site, not signed in: sign-in / sign-up only (unless exploring demo data).
  if (hosted && !session && !demo) {
    const props = { server: config.couchUrl, onSignedIn: signedIn, onDemo: () => setDemo(true) };
    return <AuthShell>{route.name === "signup" ? <SignUp {...props} /> : <Login {...props} />}</AuthShell>;
  }

  const banner = bannerFor({
    route: route.name,
    hosted,
    demo,
    signedIn: !!session,
    status: feed.status,
    errorStatus: feed.errorStatus,
    error: feed.error,
    exitDemo: () => setDemo(false),
    signUp: () => {
      setDemo(false);
      navigate({ name: "signup" });
    },
    signOut,
  });

  const team = hosted ? session?.teamNumber : settings.teamNumber;

  return (
    <Shell
      route={route}
      status={feed.status}
      lastSync={feed.lastSync}
      now={now}
      team={team}
      counts={feed.loaded ? { teams: teams.length, matches: matches.length } : undefined}
      account={hosted && session ? { label: `FRC ${session.teamNumber}`, onSignOut: signOut } : undefined}
      onSearch={() => setPaletteOpen(true)}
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
        {(route.name === "overview" || route.name === "login" || route.name === "signup") && (
          <Overview feed={feed} teams={teams} fresh={fresh} now={now} hosted={hosted} />
        )}
        {route.name === "teams" && <Teams feed={feed} teams={teams} team={route.team} now={now} />}
        {route.name === "matches" && <Matches feed={feed} match={route.match} fresh={fresh} now={now} />}
        {route.name === "pit" && <Pit />}
        {route.name === "settings" &&
          (hosted ? (
            session ? (
              <Account server={config.couchUrl} session={session} feed={feed} onSessionChange={sessionChanged} onSignOut={signOut} />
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
            )
          ) : (
            <Settings settings={settings} feed={feed} onSave={updateSettings} />
          ))}
      </main>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} teams={teams} matches={matches} />

      {unseen > 0 && (
        <div className="toast" role="status" aria-live="polite">
          <span className="dot pulse" style={{ background: "var(--success)" }} />
          <span className="t-label-lg">{pluralize(unseen, "new report")}</span>
          <a className="text-action" href="#/overview" onClick={clearUnseen}>
            View
          </a>
          <button type="button" className="icon-btn" style={{ width: 28, height: 28, border: "none" }} aria-label="Dismiss" onClick={clearUnseen}>
            <Icon name="close" size={14} />
          </button>
        </div>
      )}
    </Shell>
  );
}

function bannerFor(o: {
  route: string;
  hosted: boolean;
  demo: boolean;
  signedIn: boolean;
  status: string;
  errorStatus: number | null;
  error: string | null;
  exitDemo: () => void;
  signUp: () => void;
  signOut: () => void;
}): { title: string; body: ReactNode; action: ReactNode } | null {
  if (o.route === "settings") return null;
  if (o.hosted && o.demo && !o.signedIn) {
    return {
      title: "You're exploring demo data",
      body: "Sign in or create a team account to see your own scouting reports.",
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
      title: "Your team database isn't ready",
      body: "It's created automatically right after sign-up. If this persists, the server needs couch_peruser enabled; contact the site admin.",
      action: null,
    };
  }
  if (o.hosted && o.status === "error" && o.errorStatus === 401) {
    return {
      title: "Your password changed",
      body: "Sign in again with the new team password.",
      action: <PrimaryButton onClick={o.signOut}>Sign in</PrimaryButton>,
    };
  }
  if (o.status === "unconfigured" || o.status === "error") {
    return {
      title: o.status === "unconfigured" ? "Connect the stands database" : "Can't reach the database",
      body:
        o.status === "unconfigured"
          ? "Point the dashboard at the CouchDB server the tablets sync into, or load demo data."
          : o.error,
      action: <PrimaryButton href="#/settings">Settings</PrimaryButton>,
    };
  }
  return null;
}
