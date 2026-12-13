import { useState } from "react";
import { TopBar } from "./components/TopBar";
import { PrimaryButton } from "./components/ui";
import { useRoute } from "./lib/router";
import { loadSettings, saveSettings, type DashboardSettings } from "./lib/settings";
import { useReports } from "./lib/useReports";
import { Matches } from "./pages/Matches";
import { Overview } from "./pages/Overview";
import { Pit } from "./pages/Pit";
import { Settings } from "./pages/Settings";
import { Teams } from "./pages/Teams";

export function App() {
  const route = useRoute();
  const [settings, setSettings] = useState<DashboardSettings>(loadSettings);
  const feed = useReports(settings);

  const updateSettings = (next: DashboardSettings) => {
    saveSettings(next);
    setSettings(next);
  };

  const showBanner = route.name !== "settings" && (feed.status === "unconfigured" || feed.status === "error");

  return (
    <>
      <TopBar route={route} status={feed.status} />
      {showBanner && (
        <div className="page" style={{ paddingBottom: 0 }}>
          <div className="banner">
            <div className="banner-main">
              <div className="t-title">
                {feed.status === "unconfigured" ? "Connect the stands database" : "Can't reach the stands database"}
              </div>
              <div className="t-body-sm c-muted">
                {feed.status === "unconfigured"
                  ? "Point the dashboard at the CouchDB server the tablets sync into, or load demo data."
                  : feed.error}
              </div>
            </div>
            <PrimaryButton href="#/settings">Settings</PrimaryButton>
          </div>
        </div>
      )}
      <main>
        {route.name === "overview" && <Overview feed={feed} settings={settings} />}
        {route.name === "teams" && <Teams feed={feed} team={route.team} />}
        {route.name === "matches" && <Matches feed={feed} match={route.match} />}
        {route.name === "pit" && <Pit />}
        {route.name === "settings" && <Settings settings={settings} feed={feed} onSave={updateSettings} />}
      </main>
    </>
  );
}
