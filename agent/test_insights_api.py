"""Insights with a Claude or OpenAI key: no key or internet needed."""
import json
import unittest
from unittest.mock import Mock, patch

import insights as ins
import insights_api as api
import resonance_agent as ra

EVENT = "2026test"
DOC_ID = "ai-insights-2026test"
MESSAGES = [{"role": "system", "content": "rules"}, {"role": "user", "content": "table"}]


def claude(text, **fields):
    return 200, {"model": "claude-opus-5-5", "stop_reason": "end_turn",
                 "content": [{"type": "thinking", "thinking": ""}, {"type": "text", "text": text}], **fields}


def openai(*parts, status="completed"):
    return 200, {"model": "gpt-6.2-sol", "status": status, "output": [{"type": "reasoning"}, {"type": "message", "content": list(parts)}]}


class Ask(unittest.TestCase):
    def test_claude(self):
        request = Mock(return_value=claude("{}"))
        result = api.ask("anthropic", "sk-ant-x", "claude-opus-5-5", MESSAGES, request=request)
        self.assertEqual((result["text"], result["model"], result["device"]), ("{}", "claude-opus-5-5", "api"))
        method, url, body, headers, _ = request.call_args.args
        self.assertEqual((method, url, headers["x-api-key"]), ("POST", "https://api.anthropic.com/v1/messages", "sk-ant-x"))
        self.assertEqual((body["system"], body["messages"]), ("rules", [{"role": "user", "content": "table"}]))
        self.assertEqual(body["output_config"]["format"]["schema"]["required"], ["rankings", "summary"])
        self.assertEqual(body["fallbacks"], "default")
        # These are errors on current Claude models.
        self.assertFalse(set(body) & {"temperature", "top_p", "thinking", "tool_choice"})
        api.ask("anthropic", "k", "claude-haiku-5-5", MESSAGES, True, request)
        body, headers = request.call_args.args[2:4]
        self.assertEqual(body["output_config"]["format"]["schema"]["required"], ["picks"])
        self.assertNotIn("fallbacks", body)
        self.assertNotIn("anthropic-beta", headers)

    def test_openai(self):
        request = Mock(return_value=openai({"type": "output_text", "text": "{}"}))
        result = api.ask("openai", "sk-x", "gpt-6.2-sol", MESSAGES, request=request)
        self.assertEqual((result["text"], result["model"]), ("{}", "gpt-6.2-sol"))
        _, url, body, headers, _ = request.call_args.args
        self.assertEqual((url, headers), ("https://api.openai.com/v1/responses", {"Authorization": "Bearer sk-x"}))
        self.assertIs(body["store"], False)
        self.assertEqual(body["text"]["format"]["schema"], api.RANKINGS)

    def test_failures_say_what_to_do_without_the_key(self):
        for provider, reply, words in [
            ("anthropic", (401, {"error": {"message": "bad key sk-SECRET"}}), "rejected the API key"),
            ("openai", (429, None), "out of credit"),
            ("openai", (404, {}), "Pick another model"),
            ("anthropic", (529, {}), "having trouble"),
            ("anthropic", (400, {"error": {"message": "credit balance is too low"}}), "credit balance"),
            ("anthropic", claude("half", stop_reason="max_tokens"), "cut off"),
            ("anthropic", (200, {"stop_reason": "refusal", "content": []}), "declined"),
            ("openai", openai({"type": "refusal", "refusal": "no"}), "declined"),
            ("openai", openai(status="incomplete"), "didn't finish"),
            ("openai", openai(), "empty"),
        ]:
            with self.subTest(words=words), self.assertRaisesRegex(RuntimeError, words) as caught:
                api.ask(provider, "sk-SECRET", "m", MESSAGES, request=Mock(return_value=reply))
            self.assertNotIn("SECRET", str(caught.exception))


class Worker(unittest.TestCase):
    def setUp(self):
        self.now = 1800000000.0
        self.docs = {"team-settings": {"activeEvent": EVENT, "aiInsights": True, "aiInsightsSetup": "api", "gpuSource": "own"}}
        inputs = [{"type": "match", "event": EVENT, "robotNumber": str(t), "matchNumber": "1", "autoPerformance": "3",
                   "pointScoring": str(t), "special": ""} for t in (1, 2, 3)]
        inputs.append({"type": "pit", "event": EVENT, "team": "2", "drivetrain": "Swerve", "scoring": "private", "notes": "private"})
        self.db = Mock(team="1")
        self.db.get.side_effect = self.docs.get
        self.db.find.return_value = inputs
        self.db.put.side_effect = lambda d: self.docs.update({d["_id"]: d})
        self.account = {"provider": "anthropic", "model": "claude-opus-5-5", "key": "sk-ant-secret"}
        self.load = Mock(side_effect=lambda: self.account)
        self.request = Mock(side_effect=self.reply)
        self.worker = api.ApiInsights(self.db, self.load, log=lambda _: None, clock=lambda: self.now, request=self.request)
        epa = patch.object(ins, "fetch_epa", return_value=({}, ""))
        epa.start()
        self.addCleanup(epa.stop)

    def reply(self, method, url, body, headers, timeout):
        key = body["output_config"]["format"]["schema"]["required"][0]
        return claude(json.dumps({key: [{"team": str(t), "role": "first", "reason": "4 teleop"} for t in (3, 2, 1)], "summary": "ok"}))

    def tick(self):
        self.worker.tick({"reachable": True, "idle": True})
        if self.worker.thread:
            self.worker.thread.join(timeout=3)

    def test_ranks_the_active_event_and_sends_no_free_text(self):
        self.tick()
        doc = self.docs[DOC_ID]
        self.assertEqual((doc["source"], doc["device"], doc["model"]), ("llm", "api", "claude-opus-5-5"))
        self.assertEqual([p["team"] for p in doc["picks"]], ["3", "2"])
        self.assertEqual(self.request.call_count, 2)
        sent = json.dumps([c.args[2] for c in self.request.call_args_list])
        self.assertIn("Swerve", sent)
        self.assertNotIn("private", sent)
        self.assertNotIn("secret", json.dumps([doc, self.worker.snapshot()]))
        self.assertIsNone(self.worker.account)

    def test_same_inputs_cost_nothing_until_the_model_changes(self):
        self.tick()
        self.now += 901
        self.tick()
        self.assertEqual(self.request.call_count, 2)
        self.account = dict(self.account, model="claude-haiku-5-5")
        self.worker.refresh()
        self.tick()
        self.assertEqual(self.request.call_count, 4)

    def test_other_setups_never_load_the_key(self):
        for change in ({"aiInsights": False}, {"aiInsightsSetup": "own"}, {"aiInsightsSetup": "hybrid", "gpuSource": "cloud"}, {"aiInsightsSetup": None}):
            self.docs["team-settings"].update({"aiInsights": True, "aiInsightsSetup": "api", **change})
            self.worker.refresh()
            self.tick()
            self.assertEqual(self.worker.status["state"], "off")
        self.load.assert_not_called()
        # And a GPU worker leaves a team with a key alone.
        for remote in (True, False):
            self.assertFalse(ins.Insights._enabled(Mock(remote=remote), {"aiInsights": True, "aiInsightsSetup": "api", "gpuSource": "own"}))

    def test_error_backs_off_until_a_new_key(self):
        self.request.side_effect = None
        self.request.return_value = (401, {})
        self.tick()
        self.assertEqual(self.worker.status["state"], "error")
        self.now += 60
        self.tick()
        self.assertEqual(self.request.call_count, 1)
        self.request.side_effect = self.reply
        self.worker.refresh()
        self.tick()
        self.assertIn(DOC_ID, self.docs)

    def test_key_removed_mid_request_publishes_nothing(self):
        def removed(*args):
            self.worker.cancel.set()
            return self.reply(*args)
        self.request.side_effect = removed
        self.tick()
        self.assertNotIn(DOC_ID, self.docs)


class Options(unittest.TestCase):
    def test_agent_takes_the_key_from_the_environment_only(self):
        argv = ["--couch", "http://db", "--no-parallax", "--insights-provider", "openai", "--once"]
        with patch.dict("os.environ", {"OPENAI_API_KEY": ""}), patch("sys.stderr"), self.assertRaises(SystemExit):
            ra.main(argv)
        seen = []
        with patch.dict("os.environ", {"OPENAI_API_KEY": "sk-test"}), patch("builtins.print"), \
                patch.object(ra.Agent, "run", lambda agent, **_: seen.append((agent.insights.load_account(), agent.extras["insights"]())) or True):
            self.assertEqual(ra.main(argv), 0)
            self.assertNotIn("OPENAI_API_KEY", ra.os.environ)
        account, status = seen[0]
        self.assertEqual(account, {"provider": "openai", "model": "gpt-6.2-sol", "key": "sk-test"})
        self.assertEqual((status["provider"], status["installed"]), ("openai", True))


if __name__ == "__main__":
    unittest.main()
