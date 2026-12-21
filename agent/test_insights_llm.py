import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

import insights_llm as llm


class FakeOOM(RuntimeError):
    pass


class Inputs(dict):
    def to(self, device):
        self.device = device
        return self


class InsightsLLMTests(unittest.TestCase):
    def setUp(self):
        self.cuda = Mock(OutOfMemoryError=FakeOOM)
        self.cuda.is_available.return_value = True
        self.cuda.is_bf16_supported.return_value = True
        self.cuda.mem_get_info.return_value = (8 << 30, 16 << 30)
        torch = SimpleNamespace(cuda=self.cuda, float32="fp32", float16="fp16", bfloat16="bf16",
                                inference_mode=contextlib.nullcontext)
        self.tokenizer = Mock(return_value=Inputs(input_ids=SimpleNamespace(shape=(1, 3))))
        self.tokenizer.decode.return_value = '{"teams": []}'
        self.model = Mock()
        self.model.to.return_value = self.model
        self.model.generate.return_value = [[1, 2, 3, 4, 5]]
        self.load_tokenizer = Mock(return_value=self.tokenizer)
        self.load_model = Mock(return_value=self.model)
        transformers = SimpleNamespace(AutoTokenizer=SimpleNamespace(from_pretrained=self.load_tokenizer),
                                       AutoModelForCausalLM=SimpleNamespace(from_pretrained=self.load_model))
        modules = patch.dict(sys.modules, torch=torch, transformers=transformers)
        env = patch.dict(os.environ, {}, clear=True)
        modules.start()
        env.start()
        self.addCleanup(modules.stop)
        self.addCleanup(env.stop)
        self.request = {"messages": [{"role": "user", "content": "Rank teams"}], "temperature": 0, "json": True}

    def invoke(self, *args, stdin=None):
        stdout, stderr = io.StringIO(), io.StringIO()
        with (patch.object(sys, "stdin", io.StringIO(json.dumps(self.request) if stdin is None else stdin)),
              contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr)):
            self.assertIsNone(llm.main(list(args)))
        self.logs = stderr.getvalue()
        self.assertEqual(len(stdout.getvalue().splitlines()), 1)
        result = json.loads(stdout.getvalue())
        if result["ok"]:
            self.assertEqual(set(result), {"ok", "text", "model", "device", "seconds"})
            self.assertIsInstance(result["seconds"], float)
        else:
            self.assertEqual(set(result), {"ok", "reason", "message"})
            self.assertTrue(result["message"])
        return result

    def test_model_thresholds(self):
        for gb, size in [(16, "3"), (7.5, "3"), (7.49, "1.5"), (4, "1.5"), (3.99, "0.5"), (2, "0.5")]:
            with self.subTest(gb=gb):
                self.assertEqual(llm.choose_model(gb), f"Qwen/Qwen2.5-{size}B-Instruct")
        self.assertIsNone(llm.choose_model(1.99))

    def test_protocol_and_generation(self):
        def generate(**kwargs):
            print("model log")
            return [[1, 2, 3, 4, 5]]
        self.model.generate.side_effect = generate
        self.cuda.mem_get_info.return_value = (5 << 30, 16 << 30)
        result = self.invoke()
        self.assertIn("model log", self.logs)
        self.assertEqual(result["text"], '{"teams": []}')
        self.assertEqual(result["device"], "cuda")
        self.assertEqual(result["model"], "Qwen/Qwen2.5-1.5B-Instruct")
        self.load_model.assert_called_once_with(result["model"], torch_dtype="bf16", local_files_only=True)
        self.model.to.assert_called_once_with("cuda")
        messages = self.tokenizer.apply_chat_template.call_args.args[0]
        self.assertIn("JSON only", messages[0]["content"])
        self.assertEqual(messages[1], self.request["messages"][0])
        self.assertFalse(self.model.generate.call_args.kwargs["do_sample"])
        self.assertEqual(self.model.generate.call_args.kwargs["max_new_tokens"], 2048)
        self.tokenizer.decode.assert_called_once_with([4, 5], skip_special_tokens=True)
        self.cuda.empty_cache.assert_called_once()

    def test_reports_phases_without_prompts_or_changes_to_stdout(self):
        with tempfile.TemporaryDirectory() as folder:
            phase = Path(folder) / 'phase.json'
            os.environ['RESONANCE_MODEL_PHASE'] = str(phase)
            def load(*args, **kwargs):
                self.assertEqual(json.loads(phase.read_text())["phase"], "Loading model")
                return self.tokenizer
            self.load_tokenizer.side_effect = load
            result = self.invoke()
            self.assertEqual(json.loads(phase.read_text()), {"phase": "Generating response", "device": "cuda", "model": result["model"]})
            self.assertEqual(result['text'], '{"teams": []}')

    def test_overrides_and_temperature(self):
        os.environ.update(RESONANCE_INSIGHTS_DEVICE="cpu", RESONANCE_INSIGHTS_MODEL="team/model")
        self.request.update(temperature=1, json=False)
        result = self.invoke("--max-new-tokens", "128")
        self.assertEqual(result["device"], "cpu")
        self.load_model.assert_called_once_with("team/model", torch_dtype="fp32", local_files_only=True)
        self.cuda.is_available.assert_not_called()
        self.assertEqual(self.model.generate.call_args.kwargs["max_new_tokens"], 128)
        self.assertLessEqual(self.model.generate.call_args.kwargs["temperature"], 0.3)
        self.assertEqual(self.tokenizer.apply_chat_template.call_args.args[0], self.request["messages"])
        self.cuda.is_bf16_supported.return_value = False
        result = self.invoke("--model", "other/model", "--device", "cuda")
        self.assertEqual(result["device"], "cuda")
        self.load_model.assert_called_with("other/model", torch_dtype="fp16", local_files_only=True)

    def test_no_gpu(self):
        self.cuda.is_available.return_value = False
        self.assertEqual(self.invoke()["reason"], "no_gpu")
        self.load_model.assert_not_called()
        self.assertEqual(self.invoke("--allow-cpu")["device"], "cpu")

    def test_low_vram(self):
        self.cuda.mem_get_info.return_value = (1 << 30, 16 << 30)
        self.assertEqual(self.invoke()["reason"], "no_vram")
        self.load_model.assert_not_called()
        result = self.invoke("--allow-cpu")
        self.assertEqual(result["device"], "cpu")
        self.assertEqual(result["model"], "Qwen/Qwen2.5-1.5B-Instruct")

    def test_vram_guard_before_loading(self):
        self.assertEqual(self.invoke("--min-free-gb", "9")["reason"], "no_vram")
        self.cuda.mem_get_info.side_effect = [(8 << 30, 16 << 30), (6 << 30, 16 << 30)]
        self.assertEqual(self.invoke()["reason"], "no_vram")
        self.load_model.assert_not_called()

    def test_missing_model_offline(self):
        self.load_model.side_effect = OSError("not cached")
        self.assertEqual(self.invoke()["reason"], "no_model")
        self.load_model.assert_called_once()
        self.assertTrue(self.load_model.call_args.kwargs["local_files_only"])
        self.assertEqual(os.environ["HF_HUB_OFFLINE"], "1")

    def test_download_opt_in(self):
        os.environ["RESONANCE_INSIGHTS_DOWNLOAD"] = "1"
        self.load_tokenizer.side_effect = [OSError("not cached"), self.tokenizer]
        self.assertTrue(self.invoke()["ok"])
        self.assertEqual([c.kwargs["local_files_only"] for c in self.load_tokenizer.call_args_list], [True, False])

    def test_oom_and_other_errors(self):
        self.model.generate.side_effect = FakeOOM("out of memory")
        self.assertEqual(self.invoke()["reason"], "no_vram")
        self.cuda.empty_cache.assert_called_once()
        self.model.generate.side_effect = RuntimeError("bad input")
        self.assertEqual(self.invoke()["reason"], "error")

    def test_cli_error_exits_zero_with_one_line(self):
        proc = subprocess.run([sys.executable, "-I", "-S", llm.__file__], input="{}", text=True,
                              capture_output=True, check=True)
        self.assertEqual(len(proc.stdout.splitlines()), 1)
        self.assertEqual(json.loads(proc.stdout)["reason"], "error")

    def test_bad_input(self):
        self.assertEqual(self.invoke(stdin="not JSON")["reason"], "error")
        self.assertEqual(self.invoke(stdin='{"messages":[]}')["reason"], "error")
        self.assertEqual(self.invoke("--device", "other")["reason"], "error")
        self.assertEqual(self.invoke("--max-new-tokens", "no")["reason"], "error")
        self.load_model.assert_not_called()
