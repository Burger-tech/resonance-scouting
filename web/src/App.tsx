import { useState } from "react";
import { TopBar } from "./components/TopBar";
import { PrimaryButton, SecondaryButton } from "./components/ui";
import { clearSession, loadSession, saveSession, userDbName, type TeamSession } from "./lib/auth";
import type { AppConfig } from "./lib/config";
import { navigate, useRoute } from "./lib/router";
import { loadSettings, saveSettings, type DashboardSettings } from "./lib/settings";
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
  const hosted = config.mode === "hosted";
  const [settings, setSettings] = useState<DashboardSettings>(() => loadSettings(config));
  const [session, setSession] = useState<TeamSession | null>(() => (hosted ? loadSession() : null));
  const [remember, setRemember] = useState(() => (hosted ? (loadSession()?.remember ?? false) : false));

  const demo = settings.source === "demo";
  const source: FeedSource = demo
    ? { kind: "demo" }
    : hosted
      ? session
        ? { kind: "couch", url: config.couchUrl, db: userDbName(session.username), username: session.username, password: session.password }
        : { kind: "none" }
      : { kind: "couch", url: settings.url, db: settings.db, username: settings.username, password: settings.password };
  const feed = useReports(source);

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

  const team = hosted ? session?.teamNumber : settings.teamNumber;

  // Public site, not signed in: sign-in / sign-up screens only (unless exploring demo data).
  if (hosted && !session && !demo) {
    const props = { server: config.couchUrl, onSignedIn: signedIn, onDemo: () => setDemo(true) };
    return (
      <>
        <TopBar route={route} status={feed.status} showNav={false} />
        <main>{route.name === "signup" ? <SignUp {...props} /> : <Login {...props} />}</main>
      </>
    );
  }

  const conn = source.kind === "couch" ? { url: source.url, db: source.db } : null;
  const banner = (() => {
    if (route.name === "settings") return null;
    if (hosted && demo && !session) {
      return {
        title: "You're exploring demo data",
        body: "Sign in or create a team account to see your own scouting reports.",
        action: (
          <>
            <SecondaryButton onClick={() => setDemo(false)}>Exit demo</SecondaryButton>
            <PrimaryButton onClick={() => { setDemo(false); navigate({ name: "signup" }); }}>Create account</PrimaryButton>
          </>
        ),
      };
    }
    if (hosted && feed.status === "error" && feed.errorStatus === 404) {
      return {
        title: "Your team database isn't ready",
        body: "It's created automatically right after sign-up. If this persists, the server needs couch_peruser enabled; contact the site admin.",
        action: null,
      };
    }
    if (hosted && feed.status === "error" && feed.errorStatus === 401) {
      return {
        title: "Your password changed",
        body: "Sign in again with the new team password.",
        action: <PrimaryButton onClick={signOut}>Sign in</PrimaryButton>,
      };
    }
    if (feed.status === "unconfigured" || feed.status === "error") {
      return {
        title: feed.status === "unconfigured" ? "Connect the stands database" : "Can't reach the stands database",
        body:
          feed.status === "unconfigured"
            ? "Point the dashboard at the CouchDB server the tablets sync into, or load demo data."
            : feed.error,
        action: <PrimaryButton href="#/settings">Settings</PrimaryButton>,
      };
    }
    return null;
  })();

  return (
    <>
      <TopBar route={route} status={feed.status} team={team} />
      {banner && (
        <div className="page" style={{ paddingBottom: 0 }}>
          <div className="banner">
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
          <Overview feed={feed} conn={conn} />
        )}
        {route.name === "teams" && <Teams feed={feed} team={route.team} />}
        {route.name === "matches" && <Matches feed={feed} match={route.match} />}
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
                  <PrimaryButton onClick={() => { setDemo(false); navigate({ name: "login" }); }}>Sign in</PrimaryButton>
                </div>
              </div>
            )
          ) : (
            <Settings settings={settings} feed={feed} onSave={updateSettings} />
          ))}
      </main>
    </>
  );
}
