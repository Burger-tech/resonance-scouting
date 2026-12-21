#!/usr/bin/env python3
"""One chat request on stdin, one JSON response on stdout, then give Parallax the GPU back."""

import argparse
import contextlib
import gc
import json
import math
import os
import sys
import time


# GiB, including room for generation. The installer uses the same table with total VRAM.
MODELS = {
    "Qwen/Qwen2.5-3B-Instruct": 7.5,
    "Qwen/Qwen2.5-1.5B-Instruct": 4.0,
    "Qwen/Qwen2.5-0.5B-Instruct": 2.0,
}
CPU_MODEL = "Qwen/Qwen2.5-1.5B-Instruct"


def choose_model(free_gb):
    return next((name for name, minimum in MODELS.items() if free_gb >= minimum), None)


class Unavailable(Exception):
    def __init__(self, reason, message):
        super().__init__(message)
        self.reason = reason


class Parser(argparse.ArgumentParser):
    def error(self, message):
        # Bad arguments are protocol errors too, not a usage message and exit 2.
        raise ValueError(message)


def options(argv):
    parser = Parser(add_help=False, allow_abbrev=False)
    parser.add_argument("--model", default=os.getenv("RESONANCE_INSIGHTS_MODEL"))
    parser.add_argument("--device", default=os.getenv("RESONANCE_INSIGHTS_DEVICE") or "auto")
    parser.add_argument("--allow-cpu", action="store_true")
    parser.add_argument("--max-new-tokens", type=int, default=2048)
    parser.add_argument("--min-free-gb", type=float, default=0)
    args = parser.parse_args(argv)
    if args.device not in ("auto", "cuda", "cpu"):
        raise ValueError("Expected device auto, cuda or cpu")
    if not math.isfinite(args.min_free_gb) or args.min_free_gb < 0 or args.max_new_tokens < 1:
        raise ValueError("Expected nonnegative free memory and a positive token limit")
    return args


def read_request():
    request = json.load(sys.stdin)
    messages = request["messages"]
    if not isinstance(messages, list) or not messages or not all(
        isinstance(m, dict) and m.get("role") in ("system", "user") and isinstance(m.get("content"), str)
        for m in messages
    ):
        raise ValueError("Expected a nonempty list of system/user messages")
    if request.get("json"):
        instruction = "Answer with JSON only. No Markdown or extra text."
        if messages[0]["role"] == "system":
            messages[0]["content"] += "\n" + instruction
        else:
            messages.insert(0, {"role": "system", "content": instruction})
    temperature = float(request.get("temperature", 0))
    if not math.isfinite(temperature) or temperature < 0:
        raise ValueError("Expected a nonnegative temperature")
    return messages, min(temperature, 0.3)


def select_device(torch, args):
    if args.device != "cpu":
        if torch.cuda.is_available():  # also the PyTorch interface for ROCm
            free = torch.cuda.mem_get_info()[0] / 2**30
            name = args.model or choose_model(free)
            if name and free >= max(args.min_free_gb, MODELS.get(name, 2)):
                return "cuda", name
            if not args.allow_cpu:
                raise Unavailable("no_vram", f"Only {free:.2f} GiB free for insights")
        elif not args.allow_cpu:
            raise Unavailable("no_gpu", "PyTorch cannot see a CUDA or ROCm GPU")
    return "cpu", args.model or CPU_MODEL


def progress(phase, name, device):
    # A private, short-lived side channel; stdout remains the single final JSON response.
    path = os.getenv("RESONANCE_MODEL_PHASE")
    if path:
        try:
            with open(path + ".tmp", "w", encoding="utf-8") as stream:
                json.dump({"phase": phase, "model": name, "device": device}, stream)
            os.replace(path + ".tmp", path)
        except OSError:
            pass  # Progress reporting must not break a generation.


def generate(torch, args, device, name, messages, temperature):
    progress("Loading model", name, device)
    from transformers import AutoModelForCausalLM, AutoTokenizer

    dtype = torch.float32
    if device == "cuda":
        dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
    for local_only in (True, False):
        try:
            tokenizer = AutoTokenizer.from_pretrained(name, local_files_only=local_only)
            # Parallax may have started a phase since we chose the model.
            if device == "cuda":
                free = torch.cuda.mem_get_info()[0] / 2**30
                if free < max(args.min_free_gb, MODELS.get(name, 2)):
                    raise Unavailable("no_vram", f"Only {free:.2f} GiB still free for {name}")
            model = AutoModelForCausalLM.from_pretrained(name, torch_dtype=dtype, local_files_only=local_only)
            break
        except OSError as exc:
            if not local_only or os.getenv("RESONANCE_INSIGHTS_DOWNLOAD") != "1":
                raise Unavailable("no_model", f"Cannot load {name}: {exc}") from exc
    try:
        progress("Moving model to GPU" if device == "cuda" else "Preparing model", name, device)
        model.to(device).eval()
        # Explicitly tokenize the rendered chat: apply_chat_template's tensor return type
        # differs between Parallax's transformers 4 and the bumper reader's transformers 5.
        prompt = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
        inputs = tokenizer(prompt, add_special_tokens=False, return_tensors="pt").to(device)
        sampling = {"do_sample": True, "temperature": temperature} if temperature else {"do_sample": False}
        progress("Generating response", name, device)
        with torch.inference_mode():
            output = model.generate(**inputs, max_new_tokens=min(args.max_new_tokens, 8192), **sampling)
        return tokenizer.decode(output[0][inputs["input_ids"].shape[-1]:], skip_special_tokens=True)
    finally:
        del model


def run(argv):
    start = time.monotonic()
    args = options(argv)
    messages, temperature = read_request()
    if os.getenv("RESONANCE_INSIGHTS_DOWNLOAD") != "1":
        os.environ["HF_HUB_OFFLINE"] = "1"
    import torch

    device = None
    try:
        device, name = select_device(torch, args)
        text = generate(torch, args, device, name, messages, temperature)
        return {"ok": True, "text": text, "model": name, "device": device, "seconds": time.monotonic() - start}
    except torch.cuda.OutOfMemoryError as exc:
        return {"ok": False, "reason": "no_vram", "message": str(exc) or "GPU out of memory"}
    finally:
        if device == "cuda":
            gc.collect()
            torch.cuda.empty_cache()


def main(argv=None, *, output=None):
    with contextlib.redirect_stdout(sys.stderr):
        try:
            result = run(argv)
        except Unavailable as exc:
            result = {"ok": False, "reason": exc.reason, "message": str(exc)}
        except Exception as exc:
            result = {"ok": False, "reason": "error", "message": str(exc) or type(exc).__name__}
    print(json.dumps(result), file=output)


if __name__ == "__main__":
    # Native GPU libraries can also log directly to fd 1, bypassing sys.stdout.
    with os.fdopen(os.dup(1), "w") as response:
        os.dup2(2, 1)
        main(output=response)
