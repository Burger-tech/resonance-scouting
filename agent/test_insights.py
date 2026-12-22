"""AI insights tests: no GPU, model packages, database or internet needed."""
import json
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import insights as ins
import resonance_agent as ra


EVENT = "2026test"
BLOCK = {"reachable": True, "job": None, "teams": ["1", "2", "3", "4"], "event": EVENT}
DOC_ID = "ai-insights-2026test"


def report(team, match, auto, teleop, special=""):
    return {"type": "match", "event": EVENT, "robotNumber": str(team), "matchNumber": str(match),
            "autoPerformance": str(auto), "pointScoring": str(teleop), "special": special}


class Facts(unittest.TestCase):
    def test_observers_then_games_and_raw_flags(self):
        rows = [report(12, 1, 1, 3, "None"), report(12, 1, 3, 5, "Played Heavy Defense"),
                report(12, 2, 4, 2, "Lost Connection / Died"), report(12, 2, 4, 2, "Tipped Over"),
                report(12, 2, 4, 2, "None / Normal Operation")]
        self.assertEqual(ins.scouting(rows), {"avgAuto": 3, "avgTeleop": 3, "composite": 2.625,
                                              "flags": 2, "matches": 2})
        self.assertIsNone(ins.scouting([])["composite"])

    def test_percentile_ties_missing_and_singletons(self):
        rows = ins.baseline([{"team": "5"}, {"team": "2", "composite": 4, "epa": 10, "cyclesTeleop": 0},
                             {"team": "1", "composite": 3, "epa": 20}, {"team": "3", "composite": 3},
                             {"team": "4", "epa": 15}])
        self.assertEqual([r["team"] for r in rows], ["2", "1", "4", "3", "5"])
        self.assertEqual([r["score"] for r in rows], [75, 50, 50, 25, None])
        self.assertEqual([r["baselineRank"] for r in rows], [1, 2, 3, 4, 5])

    def test_roster_pits_event_isolation_and_parallax(self):
        docs = [{"type": "event", "event": EVENT, "roster": ["6"]}, report(1, 1, 4, 5),
                {"type": "pit", "team": "1", "timestamp": 2, "drivetrain": "Swerve", "scoring": "Shoots\nfar",
                 "autoRoutines": "A", "autoStarts": ["Left"], "endgame": "L3", "notes": "private"},
                {"type": "pit", "team": "1", "timestamp": 1, "drivetrain": "Tank"},
                {"type": "ai", "event": EVENT, "team": "2", "summary": {"cyclesTeleop": 6, "cyclesAuto": 1,
                                                                         "oppSideS": 14.5, "autoRoutines": 4}},
                {"type": "pick", "event": EVENT, "team": "2", "selected": True},
                {"type": "pick", "event": EVENT, "team": "1", "selected": False},
                {"type": "pick", "event": "else", "team": "1", "selected": True},
                {"type": "pit", "event": "else", "team": "42"}, dict(report(1, 2, 1, 1), event="else")]
        rows, drafted = ins.team_facts(EVENT, docs, ["frc3"], {"3": 7, "4": 9}, "season", None)
        facts = {r["team"]: r for r in rows}
        self.assertEqual(set(facts), {"1", "2", "3", "6"})
        self.assertEqual(drafted, {"2"})
        self.assertEqual(facts["1"]["matches"], 1)
        self.assertEqual(facts["1"]["pit"], "drivetrain=Swerve; scoring=Shoots far; endgame=L3; autoStarts=Left; autoRoutines=A")
        self.assertEqual([facts["2"][k] for k in ins.AI_FIELDS], [6, 1, 14.5, 4])
        self.assertEqual(facts["3"]["epa"], 7)
        self.assertEqual(ins.team_facts(EVENT, [], [], {"1": 9}, "event", None)[0][0]["team"], "1")

    @patch.object(ins, "fetch_epa", return_value=({}, ""))
    def test_pod_prompts_only_include_event_scoped_summaries(self, _):
        db = Mock()
        db.find.return_value = [dict(report(1, 1, 2, 5, "private"), notes="private", scouterName="private"),
                                dict(report(999, 1, 5, 5), event="else"),
                                {"type": "pit", "team": "1", "drivetrain": "Tank"},
                                {"type": "pit", "event": "else", "team": "1", "scoring": "private"},
                                {"type": "pit", "event": EVENT, "team": "2", "scoring": "private", "notes": "private",
                                 "photo": "private", "endgame": "private", "drivetrain": "Swerve", "autoStarts": ["private", "Left"]},
                                {"type": "ai", "event": EVENT, "team": "2", "summary": {"notes": "private", "cyclesAuto": 4}}]
        facts, _, scope = ins.gather(db, EVENT, [], "1", remote=True)
        selector, fields = db.find.call_args.args
        self.assertEqual(selector["event"], EVENT)
        self.assertFalse(set(fields) & {"notes", "photo", "scoring", "scouterName"})
        self.assertEqual({r["team"]: r["pit"] for r in facts}, {"1": "", "2": "drivetrain=Swerve; autoStarts=Left"})
        self.assertNotIn("private", json.dumps(ins.prompt(facts, scope)))

    def test_epa_event_season_and_failure(self):
        request = Mock(return_value=(200, [{"team": 5, "epa": {"total_points": {"mean": 0}}}]))
        self.assertEqual(ins.fetch_epa(EVENT, request), ({"5": 0}, "event"))
        self.assertIn("team_events?event=2026test&limit=1000", request.call_args.args[1])
        request.side_effect = [(200, [{"team": 1}]), (200, [{"team": "frc3", "epa_end": 4}] * 1000),
                               (200, [{"team": 4, "epa": {"breakdown": {"total_points": 10}}}])]
        self.assertEqual(ins.fetch_epa(EVENT, request), ({"3": 4, "4": 10}, "season"))
        self.assertIn("team_years?year=2026&limit=1000&offset=1000", request.call_args.args[1])
        request.side_effect = ra.HttpError(0, "offline")
        self.assertEqual(ins.fetch_epa(EVENT, request), ({}, ""))

    def test_database_projects_and_pages(self):
        request = Mock(side_effect=[(200, {"docs": [{"team": "1"}] * 1000, "bookmark": "next"}),
                                    (200, {"docs": [{"team": "2"}]})])
        db = ra.Database(couch="https://db.test", db="scouting", request=request)
        docs = list(db.find({"type": "match"}, ["team"]))
        self.assertEqual(len(docs), 1001)
        self.assertEqual(docs[-1], {"team": "2"})
        self.assertEqual(request.call_args.args[:2], ("POST", "https://db.test/scouting/_find"))
        self.assertEqual(request.call_args.args[2]["bookmark"], "next")


class Responses(unittest.TestCase):
    rows = ins.baseline([{"team": str(t), "epa": 100 - t} for t in range(1, 5)])

    def test_prompts(self):
        messages = ins.prompt(self.rows, "season")
        self.assertEqual([m["role"] for m in messages], ["system", "user"])
        self.assertIn("never invent", messages[0]["content"])
        self.assertIn('"rankings"', messages[1]["content"])
        self.assertIn("EPA: season", messages[1]["content"])
        self.assertIn("|99|", messages[1]["content"])
        picks = ins.prompt(self.rows, "event", {"team": "5", "pit": "drivetrain=Swerve"})[1]["content"]
        for phrase in ("complementary", "weaknesses", "reliability", "redundant", "Swerve", '"picks"', "first, second or either"):
            self.assertIn(phrase, picks)

    def test_unknowns_duplicates_fences_and_model_ranks(self):
        data = {"rankings": [{"team": "999"}, {"team": 4, "rank": -1, "baselineRank": 42, "reason": "a" * 220},
                             {"team": "04", "reason": "ignored"}, {"team": "3", "reason": 42}, None], "summary": "b" * 500}
        reply = "An intro {not JSON}\n```json\n" + json.dumps(data) + "\n```"
        rows, source, summary = ins.validate(reply, self.rows)
        self.assertEqual((source, summary), ("llm", "b" * 400))
        self.assertEqual([r["team"] for r in rows], ["4", "3", "1", "2"])
        self.assertEqual(rows[0], {"team": "4", "rank": 1, "reason": "a" * 200, "baselineRank": 4})
        self.assertEqual([r["reason"] for r in rows[1:]], ["", "", ""])
        self.assertEqual([r["rank"] for r in rows], [1, 2, 3, 4])

    def test_bad_or_sparse_reply_falls_back(self):
        for reply in ("garbage", "[]", '{"rankings":null}', '{"rankings":[{"team":3},{"team":3},{"team":99}]}'):
            rows, source, summary = ins.validate(reply, self.rows)
            self.assertEqual((source, summary), ("baseline", ""))
            self.assertEqual([r["team"] for r in rows], ["1", "2", "3", "4"])
            self.assertTrue(all(not r["reason"] for r in rows))

    def test_pick_cap_threshold_and_roles(self):
        rows = ins.baseline([{"team": str(t)} for t in range(1, 80)])
        reply = {"picks": [{"team": t, "role": "second" if t == 20 else "invalid"} for t in range(20, 28)]}
        picks, source, _ = ins.validate(json.dumps(reply), rows, picks=True)
        self.assertEqual((source, len(picks)), ("llm", 16))
        self.assertEqual(picks[0], {"team": "20", "role": "second", "rank": 1, "reason": ""})
        self.assertEqual(picks[1]["role"], "either")
        self.assertEqual(len(ins.validate("", rows)[0]), 60)


class Subprocess(unittest.TestCase):
    def fake(self, code, timeout=5):
        with tempfile.TemporaryDirectory() as d:
            script = Path(d) / "insights_llm.py"
            script.write_text(code)
            return ins.run_llm(sys.executable, [{"role": "user", "content": "test"}], 128, lambda: None,
                               timeout=timeout, script=script)

    def test_protocol(self):
        result = self.fake('''import json, sys
assert sys.argv[1:] == ["--max-new-tokens", "128"]
req = json.load(sys.stdin)
assert req["messages"][0]["content"] == "test" and req["json"] is True
assert isinstance(req["temperature"], float)
print(json.dumps(dict(ok=True, text="reply", model="fake", device="cpu", seconds=2.5)))''')
        self.assertEqual(result["text"], "reply")

    def test_real_child_progress_during_generation(self):
        with tempfile.TemporaryDirectory() as folder:
            child = Path(folder) / "simulate.py"
            child.write_text("""import json, os, sys, time
from pathlib import Path
json.load(sys.stdin)
p = Path(os.environ['RESONANCE_MODEL_PHASE'])
p.write_text(json.dumps(dict(model='test', device='cuda', phase='Loading model')))
# Wait until the parent sees the activity before returning the final response.
end = time.monotonic() + 9
while not Path(__file__).with_suffix(".ack").exists() and time.monotonic() < end:
    time.sleep(0.01)
print(json.dumps(dict(ok=True, model='test', device='cuda', text='done', seconds=3)))
""")
            seen = []
            def report(phase):
                seen.append(phase)
                child.with_suffix('.ack').touch()
            result = ins.run_llm(sys.executable, [], 128, lambda: None, script=child, report=report, timeout=10)
            self.assertEqual(result["text"], "done")
            self.assertEqual(seen, [{"model": "test", "device": "cuda", "phase": "Loading model"}])

    def test_bad_protocol_crash_timeout_and_low_vram(self):
        with self.assertRaises(ValueError):
            self.fake('print("not json")')
        with self.assertRaises(ValueError):
            self.fake('print(\'{"ok":true}\')')
        with self.assertRaisesRegex(RuntimeError, "code 2"):
            self.fake('raise SystemExit(2)')
        with self.assertRaises(TimeoutError):
            self.fake('import time; time.sleep(30)', timeout=0.05)
        with self.assertRaisesRegex(RuntimeError, "no_vram"):
            self.fake('print(\'{"ok":false,"reason":"no_vram","message":"full"}\')')


class Schedule(unittest.TestCase):
    def setUp(self):
        self.now = 1800000000.0
        self.docs = {"team-settings": {"activeEvent": EVENT, "aiInsights": True}}
        self.inputs = [report(i, 1, 4, i) for i in range(1, 5)] + [
            {"type": "pit", "team": "1", "event": EVENT, "scoring": "Our shooter"},
            {"type": "pick", "team": "3", "event": EVENT, "selected": True}]
        self.db = Mock(team="1")
        self.db.get.side_effect = self.docs.get
        self.db.find.return_value = self.inputs
        self.db.put.side_effect = lambda d: self.docs.update({d["_id"]: d})
        self.parallax = Mock()
        self.parallax.get.return_value = {"job_id": None}
        self.worker = ins.Insights(self.db, self.parallax, "fake", team="42", log=lambda _: None, clock=lambda: self.now)
        self.addCleanup(self.worker.shutdown)
        epa = patch.object(ins, "fetch_epa", return_value=({}, ""))
        epa.start()
        self.addCleanup(epa.stop)
        llm = patch.object(ins, "run_llm", side_effect=self.reply)
        self.llm = llm.start()
        self.addCleanup(llm.stop)

    def reply(self, python, messages, tokens, check_idle, report=None):
        check_idle()
        key = "picks" if '"picks"' in messages[1]["content"] else "rankings"
        items = [{"team": i, "role": "first", "reason": "4 auto"} for i in (1, 2, 3, 4)]
        return {"ok": True, "text": json.dumps({key: items, "summary": "ok"}), "model": "fake", "device": "cuda", "seconds": 1.5}

    def tick(self, block=BLOCK):
        self.worker.tick(block)
        if self.worker.thread:
            self.worker.thread.join(timeout=3)
            self.assertFalse(self.worker.thread.is_alive())

    def test_idle_without_video_run_uses_active_event_not_stale_parallax_event(self):
        idle = dict(BLOCK, idle=True, event='2025old')
        self.docs['team-settings'] = {'aiInsights': True, 'gpuSource': 'own', 'aiInsightsSetup': 'own'}
        self.tick(idle)
        self.llm.assert_not_called()
        self.assertIn('active event', self.worker.status['message'])
        self.docs['team-settings']['activeEvent'] = EVENT
        self.now += 60
        self.tick(idle)
        self.assertEqual(self.worker.event, EVENT)
        self.assertEqual(self.docs[DOC_ID]['event'], EVENT)
        self.assertEqual(self.llm.call_count, 2)

    def test_hybrid_uses_local_gpu_without_video_service_and_never_enables_pod(self):
        settings = dict(activeEvent=EVENT, aiInsights=True, gpuSource='cloud', aiInsightsSetup='hybrid')
        self.docs['team-settings'] = settings
        self.worker.parallax = None
        self.tick(dict(reachable=True, idle=True))
        self.assertEqual(self.docs[DOC_ID]['event'], EVENT)
        self.assertEqual(self.llm.call_count, 2)
        self.parallax.get.assert_not_called()
        self.assertTrue(self.worker.hybrid)
        self.assertFalse(ins.Insights._enabled(Mock(remote=True), settings))
        self.assertFalse(self.worker._enabled(dict(settings, aiInsights=False)))

    def test_exact_doc_and_drafted_or_own_never_suggested(self):
        self.tick()
        doc = self.docs[DOC_ID]
        self.assertEqual(set(doc), {"_id", "type", "version", "event", "ownTeam", "generatedAt", "model", "device",
                                    "seconds", "inputsHash", "dataHash", "scoutingHash", "source", "rankings", "picks", "summary", "notes"})
        self.assertEqual([doc[k] for k in ("type", "version", "event", "ownTeam", "generatedAt", "model", "device", "seconds", "source")],
                         ["ai-insights", 1, EVENT, "1", int(self.now * 1000), "fake", "cuda", 3, "llm"])
        self.assertEqual(doc["rankings"][0], {"team": "1", "rank": 1, "baselineRank": 4, "reason": "4 auto"})
        self.assertEqual([r["team"] for r in doc["picks"]], ["2", "4"])
        self.assertEqual(doc["picks"][0], {"team": "2", "rank": 1, "role": "first", "reason": "4 auto"})
        self.assertIsInstance(doc["inputsHash"], str)
        self.assertTrue(doc["notes"])
        self.assertEqual(set(self.worker.status), {"state", "at", "message", "model", "device"})
        self.assertEqual(self.worker.status["state"], "ok")
        prompt = self.llm.call_args.args[1][1]["content"]
        self.assertIn("Our shooter", prompt)
        candidates = prompt.split("Candidates:")[-1]
        self.assertNotIn("\n1|", candidates)
        self.assertNotIn("\n3|", candidates)
        self.assertNotIn("photo", self.db.find.call_args_list[0].args[1])

    def test_recheck_draft_and_opt_out_before_publish(self):
        self.db.find.side_effect = [self.inputs, [{"team": "2", "selected": True}]]
        self.tick()
        self.assertEqual(self.docs[DOC_ID]["picks"], [{"team": "4", "rank": 1, "role": "first", "reason": "4 auto"}])
        self.now += 900
        self.db.find.side_effect = None
        self.db.get.side_effect = [{"activeEvent": EVENT, "aiInsights": True}, None, {"aiInsights": False}]
        self.tick()
        self.db.put.assert_called_once()
        self.assertEqual(self.worker.status["state"], "skipped")

    def test_local_team_unknown_and_event_fallback(self):
        self.db.team = None
        self.docs["team-settings"] = {"aiInsights": True}
        self.tick()
        self.assertEqual(self.docs[DOC_ID]["ownTeam"], "42")
        self.worker.team = None
        self.now += 900
        self.tick()
        self.assertIsNone(self.docs[DOC_ID]["ownTeam"])
        self.assertEqual(self.docs[DOC_ID]["picks"], [])
        self.assertEqual(self.llm.call_count, 3)

    def test_local_cooldown_checks_settings_only_and_switches_events_promptly(self):
        self.tick()
        initial = self.worker.snapshot()
        self.assertEqual(initial['lastResult'], {'at': int(self.now * 1000), 'ranked': 4, 'picks': 2})
        self.db.get.reset_mock()
        self.db.find.reset_mock()
        self.now += 15
        self.tick()
        self.db.get.assert_not_called()
        self.now += 15
        self.tick()
        self.db.get.assert_called_once_with('team-settings')
        self.db.find.assert_not_called()
        self.assertEqual(self.worker.snapshot(), initial)
        self.docs['team-settings']['activeEvent'] = '2026other'
        self.now += 30
        self.tick()
        self.assertIsNone(self.worker.snapshot()['lastResult'])
        self.assertEqual(self.worker.event, '2026other')
        self.assertEqual(self.worker.status['state'], 'waiting')
        self.inputs.extend(dict(report(i, 1, 3, 4), event='2026third') for i in range(1, 5))
        self.docs['team-settings']['activeEvent'] = '2026third'
        self.now += 30
        self.tick()
        self.assertIn('ai-insights-2026third', self.docs)
        self.assertEqual(self.db.put.call_count, 2)
        self.docs['team-settings']['aiInsights'] = False
        self.now += 30
        self.tick()
        self.assertEqual(self.worker.snapshot()['state'], 'off')
        self.assertIsNone(self.worker.snapshot()['lastResult'])
        self.docs['team-settings'].update(aiInsights=True, activeEvent=EVENT)
        self.now += 30
        self.tick()
        self.assertEqual(self.worker.snapshot()['lastResult'], initial['lastResult'])
        self.assertEqual(self.worker.snapshot()['nextAt'], initial['nextAt'])
        self.assertEqual(self.db.put.call_count, 2)

    def test_interval_and_hash_even_after_restart(self):
        self.tick()
        self.db.find.reset_mock()
        self.now += 899
        self.tick()
        self.db.find.assert_not_called()
        self.worker.next_at = 0  # restart: respect the timestamp in CouchDB
        self.tick()
        self.db.find.assert_not_called()
        self.now += 1
        self.inputs.reverse()
        self.tick()
        self.assertEqual(self.worker.status["message"], "Inputs unchanged.")
        self.assertEqual(self.llm.call_count, 2)
        self.inputs.append(report(1, 2, 5, 4))
        self.now += 900
        self.tick()
        self.assertEqual(self.db.put.call_count, 2)

    def test_skipped_or_different_setup_never_runs(self):
        for settings in ({}, {"aiInsights": True, "gpuSource": "cloud", "aiInsightsSetup": "cloud"}):
            self.docs["team-settings"] = settings
            self.tick()
            self.assertEqual(self.worker.status["state"], "off")
            self.now += 60
        self.llm.assert_not_called()

    def account(self, state="error", **row):
        """The team ranks with an account. Its program's status doc, or none with state=None."""
        self.docs["team-settings"] = {"activeEvent": EVENT, "aiInsights": True, "aiInsightsSetup": "account", "gpuSource": "own"}
        self.rows = [] if state is None else [dict({"_id": "gpu-pc-account", "updatedAt": 1, "intervalS": 60,
                                                    "insights": {"via": "claude", "state": state}}, **row)]
        self.db.find.side_effect = lambda selector, fields: self.rows if "role" in selector else self.inputs

    def test_takes_over_when_the_account_cannot_rank_and_hands_back(self):
        self.account("ok")
        self.tick()
        self.llm.assert_not_called()
        self.assertEqual((self.worker.status["state"], self.worker.snapshot()["covering"]), ("waiting", False))
        self.rows[0].update(updatedAt=2, insights={"via": "claude", "state": "error"})
        self.now += 60
        self.tick(dict(BLOCK, event="2025old"))
        doc = self.docs[DOC_ID]
        self.assertTrue(self.worker.snapshot()["covering"])
        self.assertTrue(any("local AI" in n for n in doc["notes"]))
        self.assertNotIn("Our shooter", self.llm.call_args.args[1][1]["content"])  # the same facts the account gets
        self.rows[0].update(updatedAt=3, insights={"via": "claude", "state": "running"})
        self.inputs.append(report(1, 2, 5, 4))
        self.now += 900
        self.tick()
        self.assertEqual(self.llm.call_count, 2)
        self.assertFalse(self.worker.snapshot()["covering"])

    def test_covers_an_offline_or_missing_account_whatever_its_clock_says(self):
        self.account("ok", updatedAt=99e12)  # a clock far in the future
        self.tick()
        self.now += 60
        self.rows[0]["updatedAt"] += 1
        self.tick()
        self.now += 120
        self.tick()
        self.llm.assert_not_called()
        self.now += 60  # three missed heartbeats
        self.tick()
        self.assertEqual(self.llm.call_count, 2)
        self.docs.pop(DOC_ID)
        self.account(None)
        self.now += 900
        self.tick()
        self.assertEqual(self.llm.call_count, 4)

    def test_hosted_runner_status_is_not_an_account(self):
        self.account("ok", insights={"provider": "openai", "state": "ok"})
        self.tick()
        self.assertTrue(self.worker.covering)

    def test_never_replaces_the_accounts_ranking_of_the_same_data(self):
        self.account()
        self.tick()
        self.docs[DOC_ID].update(inputsHash="claude's", model="claude")
        self.now += 900
        self.tick()
        self.assertEqual(self.worker.status["message"], "Inputs unchanged.")
        self.assertEqual(self.docs[DOC_ID]["model"], "claude")

    def test_backup_without_a_team_number_keeps_the_accounts_picks(self):
        self.account()
        self.tick()  # as the account: team 1
        self.db.team = self.worker.team = None
        self.now += 900
        self.tick()
        self.assertEqual(self.worker.status["message"], "Inputs unchanged.")
        self.inputs.append(report(1, 2, 5, 4))
        self.now += 900
        self.tick()
        self.assertEqual(self.db.put.call_count, 2)
        self.assertEqual(self.docs[DOC_ID]["ownTeam"], "1")
        self.assertTrue(self.docs[DOC_ID]["picks"])

    def test_backup_without_epa_waits_for_new_scouting(self):
        self.account()
        with patch.object(ins, "fetch_epa", return_value=({"2": 50, "4": 9, "77": 30}, "event")):
            self.tick()
        self.now += 900
        self.tick()  # Statbotics is unreachable
        self.assertEqual(self.worker.status["message"], "Inputs unchanged.")
        self.db.put.assert_called_once()
        self.inputs.append(report(1, 2, 5, 4))
        self.now += 900
        self.tick()
        self.assertEqual(self.db.put.call_count, 2)

    def test_drops_its_result_if_the_account_ranked_first_or_setup_changed(self):
        self.account()

        def recovered(*args, **kwargs):
            self.docs[DOC_ID] = {"_id": DOC_ID, "generatedAt": self.now * 1000, "model": "claude"}
            return self.reply(*args)
        self.llm.side_effect = recovered
        self.tick()
        self.assertEqual(self.docs[DOC_ID]["model"], "claude")
        self.docs.pop(DOC_ID)

        def switched(*args, **kwargs):
            self.docs["team-settings"]["aiInsightsSetup"] = "own"
            return self.reply(*args)
        self.llm.side_effect = switched
        self.now += 900
        self.tick()
        self.db.put.assert_not_called()

    def test_only_local_ai_covers(self):
        settings = {"aiInsights": True, "aiInsightsSetup": "account"}
        self.assertTrue(self.worker._backs_up(settings))
        self.assertFalse(self.worker._backs_up(dict(settings, aiInsights=False)))
        self.assertFalse(ins.PodInsights.covers_account)

    def test_busy_off_or_unreachable(self):
        self.tick(dict(BLOCK, job={"id": "j1"}))
        self.tick({"reachable": False})
        self.db.get.assert_not_called()
        self.docs["team-settings"]["aiInsights"] = False
        self.tick()
        self.assertEqual(self.worker.status["state"], "off")
        self.db.find.assert_not_called()
        self.llm.assert_not_called()

    def test_job_appears_after_gather(self):
        self.parallax.get.return_value = {"job_id": "j1"}
        self.tick()
        self.assertEqual(self.worker.status["state"], "waiting")
        self.db.put.assert_not_called()

    def test_background_worker_single_flight_and_yields(self):
        started = threading.Event()
        release = threading.Event()

        def slow(*args, report):
            report({"phase": "Loading model", "device": "cuda", "model": "Qwen"})
            started.set()
            release.wait(3)
            return self.reply(*args)
        self.llm.side_effect = slow
        self.worker.tick(BLOCK)
        self.assertTrue(started.wait(2))
        self.assertEqual(self.worker.status["state"], "running")
        self.assertIn("Ranking 4 teams", self.worker.status["message"])
        self.assertIn("Loading model", self.worker.status["message"])
        self.assertEqual(self.worker.status["model"], "Qwen")
        self.worker.tick(BLOCK)
        self.worker.tick(dict(BLOCK, job={"id": 1}))
        release.set()
        self.worker.thread.join(timeout=3)
        self.assertEqual(self.worker.status["state"], "waiting")
        self.llm.assert_called_once()
        self.db.put.assert_not_called()

    def test_error_backs_off_ten_minutes(self):
        self.llm.side_effect = RuntimeError("no_vram")
        self.tick()
        self.assertEqual(self.worker.status["state"], "error")
        self.now += 599
        self.tick()
        self.llm.assert_called_once()
        self.db.put.assert_not_called()
        self.now += 1
        self.llm.side_effect = self.reply
        self.tick()
        self.db.put.assert_called_once()

    def test_bad_generation_writes_baseline_not_invented_stats(self):
        self.llm.side_effect = None
        self.llm.return_value = {"text": "bad JSON", "model": "fake", "seconds": 1, "device": "cpu"}
        self.tick()
        doc = self.docs[DOC_ID]
        self.assertEqual(doc["source"], "baseline")
        self.assertEqual([r["team"] for r in doc["rankings"]], ["4", "3", "2", "1"])
        self.assertEqual([r["team"] for r in doc["picks"]], ["4", "2"])
        self.assertTrue(all(not r["reason"] for r in doc["rankings"] + doc["picks"]))


if __name__ == "__main__":
    unittest.main()
