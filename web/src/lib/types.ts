/**
 * A single match report, exactly as the tablet app writes it
 * (see android/app/src/main/java/.../MatchScoring.kt → MatchData.toJsonString).
 * Ratings are stored as strings ("1".."5") on the tablet, so they are kept as
 * strings here too and parsed when aggregated.
 */
export interface MatchReport {
  id: string;
  matchNumber: string;
  scouterName: string;
  scoutingTeam: string;
  robotNumber: string;
  autoPerformance: string;
  pointScoring: string;
  special: string;
  text: string;
  timestamp: number;
}

export interface RobotStats {
  robotNumber: string;
  matches: MatchReport[];
  avgAuto: number;
  avgTeleop: number;
  totalPerformance: number;
}

export interface MatchSummary {
  matchNumber: string;
  reports: MatchReport[];
  robots: string[];
  scouts: string[];
  flagged: number;
  latest: number;
}

export const NORMAL_STATUS = "None / Normal Operation";
