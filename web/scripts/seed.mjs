#!/usr/bin/env node
// Creates the database (if needed) and inserts sample match reports in the
// exact JSON shape the tablets write. Usage:
//   COUCHDB_URL=http://admin:admin@localhost:5984 COUCHDB_DB=scouting npm run seed
const base = (process.env.COUCHDB_URL ?? "http://admin:admin@localhost:5984").replace(/\/+$/, "");
const db = process.env.COUCHDB_DB ?? "scouting";
const count = Number(process.env.MATCHES ?? 12);

const parsed = new URL(base);
const auth = parsed.username
  ? { Authorization: `Basic ${Buffer.from(`${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`).toString("base64")}` }
  : {};
parsed.username = "";
parsed.password = "";
const root = parsed.toString().replace(/\/+$/, "");
const headers = { "Content-Type": "application/json", ...auth };

const teams = ["9068", "254", "1678", "2056", "4414", "1323", "118", "971", "3476", "6328"];
const scouts = ["Avery", "Jordan", "Sam", "Riley", "Quinn", "Morgan"];
const special = ["None / Normal Operation", "None / Normal Operation", "None / Normal Operation", "Played Heavy Defense", "Lost Connection / Died", "Broke Down (Mechanical)", "Tipped Over"];
const notes = ["", "", "Fast cycles.", "Missed auto.", "Great driver.", "Intake jammed."];
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const rating = () => String(1 + Math.floor(Math.random() * 5));

const res = await fetch(`${root}/${db}`, { method: "PUT", headers });
if (!res.ok && res.status !== 412) throw new Error(`Create db failed: ${res.status} ${await res.text()}`);

const docs = [];
const now = Date.now();
for (let m = 1; m <= count; m++) {
  const lineup = [...teams].sort(() => Math.random() - 0.5).slice(0, 6);
  lineup.forEach((robot, i) => {
    const ts = now - (count - m) * 8 * 60_000 - i * 15_000;
    const scout = scouts[i];
    const stamp = new Date(ts).toISOString().slice(0, 16).replace("T", "_").replace(":", "-");
    docs.push({
      _id: `${m}_${stamp}_${scout}_${robot}`,
      type: "match",
      matchNumber: String(m),
      scouterName: scout,
      scoutingTeam: "9068",
      robotNumber: robot,
      autoPerformance: rating(),
      pointScoring: rating(),
      special: pick(special),
      text: pick(notes),
      timestamp: ts,
    });
  });
}

const bulk = await fetch(`${root}/${db}/_bulk_docs`, { method: "POST", headers, body: JSON.stringify({ docs }) });
if (!bulk.ok) throw new Error(`Bulk insert failed: ${bulk.status} ${await bulk.text()}`);
console.log(`Seeded ${docs.length} reports across ${count} matches into ${root}/${db}`);
