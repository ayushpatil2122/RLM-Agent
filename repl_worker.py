"""Restricted Python REPL worker used by the RLM agent.

The worker is deliberately a separate process. It has no API key and no
network access of its own. When generated code calls ``llm_query`` or
``rlm_query``, the worker asks the parent process over stdin/stdout and waits
for the answer. The parent owns all model access and budget accounting.

This is an AST-filtered sandbox, not a security boundary. Run the app locally
or inside a hardened container; do not expose arbitrary users to it.
"""

from __future__ import annotations

import ast
import builtins
import collections
import contextlib
import io
import json
import math
import re
import sys
import time
import traceback
from collections import Counter, defaultdict

# The parent always speaks UTF-8. Windows consoles default to a legacy code
# page, which would otherwise corrupt non-ASCII context and observations.
for _stream in (sys.stdin, sys.stdout):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")

PROTOCOL_OUT = sys.stdout
PROTOCOL_IN = sys.stdin

MAX_CODE_CHARS = 20_000
MAX_OUTPUT_CHARS = 12_000

# Optional best-effort resource limits on Unix. Windows has no equivalent here.
try:  # pragma: no cover - platform dependent
    import resource

    resource.setrlimit(resource.RLIMIT_AS, (2 * 1024**3, 2 * 1024**3))
    resource.setrlimit(resource.RLIMIT_CPU, (120, 120))
except Exception:
    pass


class ReplInputError(ValueError):
    pass


class SafetyValidator(ast.NodeVisitor):
    """Reject the obvious escape hatches before code reaches exec()."""

    FORBIDDEN_NAMES = {
        "__import__",
        "open",
        "exec",
        "eval",
        "compile",
        "globals",
        "locals",
        "vars",
        "getattr",
        "setattr",
        "delattr",
        "input",
        "breakpoint",
        "exit",
        "quit",
        "help",
        "dir",
        "object",
        "type",
        "super",
        "memoryview",
        "classmethod",
        "staticmethod",
        "property",
    }

    FORBIDDEN_ATTRS = {
        "format",
        "format_map",
        "mro",
        "subclasses",
        "subclasshook",
        "init_subclass",
        "class_getitem",
    }

    def _reject(self, node: ast.AST, reason: str) -> None:
        raise ReplInputError(f"{reason} (line {getattr(node, 'lineno', '?')})")

    def visit_Import(self, node: ast.Import) -> None:
        self._reject(node, "Imports are disabled in the REPL")

    def visit_ImportFrom(self, node: ast.ImportFrom) -> None:
        self._reject(node, "Imports are disabled in the REPL")

    def visit_FunctionDef(self, node: ast.FunctionDef) -> None:
        self._reject(node, "Function definitions are disabled; write a short expression instead")

    def visit_AsyncFunctionDef(self, node: ast.AsyncFunctionDef) -> None:
        self._reject(node, "Async functions are disabled in the REPL")

    def visit_ClassDef(self, node: ast.ClassDef) -> None:
        self._reject(node, "Class definitions are disabled in the REPL")

    def visit_With(self, node: ast.With) -> None:
        self._reject(node, "with statements are disabled in the REPL")

    def visit_AsyncWith(self, node: ast.AsyncWith) -> None:
        self._reject(node, "Async context managers are disabled in the REPL")

    def visit_AsyncFor(self, node: ast.AsyncFor) -> None:
        self._reject(node, "Async loops are disabled in the REPL")

    def visit_Await(self, node: ast.Await) -> None:
        self._reject(node, "await is disabled in the REPL")

    def visit_Yield(self, node: ast.Yield) -> None:
        self._reject(node, "yield is disabled in the REPL")

    def visit_YieldFrom(self, node: ast.YieldFrom) -> None:
        self._reject(node, "yield is disabled in the REPL")

    def visit_Global(self, node: ast.Global) -> None:
        self._reject(node, "global is disabled in the REPL")

    def visit_Nonlocal(self, node: ast.Nonlocal) -> None:
        self._reject(node, "nonlocal is disabled in the REPL")

    def visit_Delete(self, node: ast.Delete) -> None:
        self._reject(node, "del is disabled in the REPL")

    def visit_Name(self, node: ast.Name) -> None:
        if node.id in self.FORBIDDEN_NAMES or node.id.startswith("__"):
            self._reject(node, f"Name '{node.id}' is not available")
        self.generic_visit(node)

    def visit_Attribute(self, node: ast.Attribute) -> None:
        if node.attr.startswith("_") or node.attr in self.FORBIDDEN_ATTRS:
            self._reject(node, f"Attribute '{node.attr}' is not available")
        self.generic_visit(node)


class LimitedWriter(io.StringIO):
    def __init__(self, limit: int) -> None:
        super().__init__()
        self.limit = limit
        self.truncated = False

    def write(self, value: str) -> int:  # type: ignore[override]
        if self.tell() >= self.limit:
            self.truncated = True
            return len(value)
        remaining = self.limit - self.tell()
        if len(value) > remaining:
            self.truncated = True
            value = value[:remaining]
        return super().write(value)


def _clip(value: str, limit: int) -> str:
    if len(value) <= limit:
        return value
    return value[:limit] + f"\n… [truncated {len(value) - limit:,} chars]"


class ReplRuntime:
    def __init__(self, config: dict) -> None:
        self.context = str(config.get("context", ""))
        self.question = str(config.get("question", ""))
        self.max_output = int(config.get("max_output", MAX_OUTPUT_CHARS))
        self.max_subquery_chars = int(config.get("max_subquery_chars", 32_000))
        self.scratch: dict = {}
        self._request_id = 0
        self.namespace: dict = {}

        self.namespace.update(
            {
                "__builtins__": self._safe_builtins(),
                "context": self.context,
                "question": self.question,
                "scratch": self.scratch,
                "re": re,
                "json": json,
                "math": math,
                "collections": collections,
                "Counter": Counter,
                "defaultdict": defaultdict,
                "search": self.search,
                "chunks": self.chunks,
                "llm_query": self.llm_query,
                "llm_query_batched": self.llm_query_batched,
                "rlm_query": self.rlm_query,
            }
        )

    @staticmethod
    def _safe_builtins() -> dict:
        allowed = {
            "abs",
            "all",
            "any",
            "bool",
            "chr",
            "dict",
            "divmod",
            "enumerate",
            "filter",
            "float",
            "int",
            "isinstance",
            "len",
            "list",
            "map",
            "max",
            "min",
            "ord",
            "pow",
            "print",
            "range",
            "repr",
            "reversed",
            "round",
            "set",
            "slice",
            "sorted",
            "str",
            "sum",
            "tuple",
            "zip",
            "Exception",
            "ValueError",
            "TypeError",
            "KeyError",
            "IndexError",
            "RuntimeError",
        }
        return {name: getattr(builtins, name) for name in allowed}

    # ------------------------------------------------------------------
    # Helpers exposed to generated code
    # ------------------------------------------------------------------
    def search(
        self,
        pattern: str,
        text: str | None = None,
        flags: int = 0,
        max_results: int = 50,
    ) -> list[dict]:
        """Regex search with positions and short previews, never huge matches."""

        source = self.context if text is None else str(text)
        try:
            regex = re.compile(str(pattern), int(flags))
        except re.error as exc:
            raise ValueError(f"Invalid regular expression: {exc}") from exc

        limit = max(1, min(int(max_results), 200))
        results: list[dict] = []
        for match in regex.finditer(source):
            start, end = match.span()
            preview_start = max(0, start - 70)
            preview_end = min(len(source), end + 70)
            preview = source[preview_start:preview_end].replace("\n", " ")
            results.append(
                {
                    "match": _clip(match.group(0), 500),
                    "start": start,
                    "end": end,
                    "line": source.count("\n", 0, start) + 1,
                    "preview": _clip(preview, 400),
                }
            )
            if len(results) >= limit:
                break
        return results

    def chunks(
        self,
        text: str | None = None,
        size: int = 4_000,
        overlap: int = 200,
    ) -> list[dict]:
        """Split text into inspectable, position-aware chunks."""

        source = self.context if text is None else str(text)
        size = max(200, min(int(size), 100_000))
        overlap = max(0, min(int(overlap), size - 1))
        step = size - overlap
        output: list[dict] = []
        start = 0
        while start < len(source):
            end = min(start + size, len(source))
            output.append(
                {
                    "index": len(output),
                    "start": start,
                    "end": end,
                    "text": source[start:end],
                }
            )
            if end >= len(source):
                break
            start += step
        return output

    def llm_query(self, prompt: str, text: str | None = None) -> str:
        """Ask a fresh sub-LLM a question about a piece of text."""

        source = self.context if text is None else str(text)
        if len(source) > self.max_subquery_chars:
            raise ValueError(
                f"Text is {len(source):,} chars, over the {self.max_subquery_chars:,}-char "
                "sub-query limit. Split it into chunks and use llm_query_batched."
            )
        return self._request("llm", str(prompt), source)

    def llm_query_batched(
        self,
        prompts: list[str],
        texts: list[str] | None = None,
    ) -> list[str]:
        """Run several sub-LLM calls in order. Useful for map-style analysis."""

        if isinstance(prompts, str) or not isinstance(prompts, (list, tuple)):
            raise TypeError("prompts must be a list of strings")
        if texts is None:
            text_list: list[str | None] = [None] * len(prompts)
        elif isinstance(texts, str):
            text_list = [texts] * len(prompts)
        elif isinstance(texts, (list, tuple)) and len(texts) == len(prompts):
            text_list = [str(item) for item in texts]
        else:
            raise ValueError("texts must be a string or a list matching prompts")

        return [
            self.llm_query(str(prompt), text)
            for prompt, text in zip(prompts, text_list)
        ]

    def rlm_query(self, question: str, text: str | None = None) -> str:
        """Recursively hand a hard sub-problem to another full RLM agent."""

        source = self.context if text is None else str(text)
        return self._request("rlm", str(question), source)

    def _request(self, kind: str, prompt: str, text: str) -> str:
        self._request_id += 1
        request_id = self._request_id
        PROTOCOL_OUT.write(
            json.dumps(
                {
                    "type": "llm_request",
                    "req_id": request_id,
                    "kind": kind,
                    "prompt": prompt,
                    "text": text,
                },
                ensure_ascii=False,
            )
            + "\n"
        )
        PROTOCOL_OUT.flush()

        line = PROTOCOL_IN.readline()
        if not line:
            raise RuntimeError("The parent agent disconnected during a sub-query.")
        try:
            response = json.loads(line)
        except json.JSONDecodeError as exc:
            raise RuntimeError("The parent sent an invalid sub-query response.") from exc

        if response.get("type") != "llm_response" or response.get("req_id") != request_id:
            raise RuntimeError("The parent sent an unexpected sub-query response.")
        if not response.get("ok"):
            raise RuntimeError(str(response.get("error") or "Sub-query failed."))
        return str(response.get("content", ""))

    # ------------------------------------------------------------------
    # Execution
    # ------------------------------------------------------------------
    def execute(self, code: str) -> dict:
        started = time.perf_counter()
        output = ""
        error: str | None = None

        if len(code) > MAX_CODE_CHARS:
            return {
                "output": "",
                "error": f"Code is too long ({len(code):,} chars; limit {MAX_CODE_CHARS:,}).",
                "duration_ms": 0,
            }

        try:
            tree = ast.parse(code, filename="<rlm>", mode="exec")
            SafetyValidator().visit(tree)
            ast.fix_missing_locations(tree)

            last_expr = None
            if tree.body and isinstance(tree.body[-1], ast.Expr):
                last_expr = tree.body[-1]
                body = ast.Module(body=tree.body[:-1], type_ignores=[])
            else:
                body = tree

            capture = LimitedWriter(self.max_output)
            with contextlib.redirect_stdout(capture):
                exec(compile(body, "<rlm>", "exec"), self.namespace, self.namespace)
                value = None
                if last_expr is not None:
                    expression = ast.Expression(body=last_expr.value)
                    ast.fix_missing_locations(expression)
                    value = eval(compile(expression, "<rlm>", "eval"), self.namespace, self.namespace)

            printed = capture.getvalue()
            if capture.truncated:
                printed += "\n… [output truncated]"
            pieces: list[str] = []
            if printed.strip():
                pieces.append(printed.rstrip())
            if value is not None:
                pieces.append(f"=> {_clip(repr(value), self.max_output)}")
            output = "\n".join(pieces)
        except ReplInputError as exc:
            error = f"SafetyError: {exc}"
        except SyntaxError as exc:
            error = f"SyntaxError: {exc.msg} (line {exc.lineno})"
        except Exception as exc:  # noqa: BLE001 - errors are shown to the model
            error = f"{type(exc).__name__}: {exc}"

        duration_ms = int((time.perf_counter() - started) * 1000)
        return {
            "output": _clip(output, self.max_output + 500),
            "error": error,
            "duration_ms": duration_ms,
        }


def _send(payload: dict) -> None:
    PROTOCOL_OUT.write(json.dumps(payload, ensure_ascii=False) + "\n")
    PROTOCOL_OUT.flush()


def main() -> None:
    runtime: ReplRuntime | None = None
    for raw_line in PROTOCOL_IN:
        try:
            message = json.loads(raw_line)
        except json.JSONDecodeError:
            _send({"type": "fatal", "error": "Invalid protocol message."})
            return

        message_type = message.get("type")
        if message_type == "init":
            runtime = ReplRuntime(message)
            _send({"type": "ready"})
            continue

        if message_type == "shutdown":
            return

        if message_type == "exec":
            if runtime is None:
                _send(
                    {
                        "type": "result",
                        "id": message.get("id"),
                        "output": "",
                        "error": "REPL was not initialized.",
                        "duration_ms": 0,
                    }
                )
                continue
            result = runtime.execute(str(message.get("code", "")))
            result.update({"type": "result", "id": message.get("id")})
            _send(result)
            continue

        _send({"type": "fatal", "error": f"Unknown protocol message: {message_type}"})
        return


if __name__ == "__main__":
    try:
        main()
    except Exception:  # pragma: no cover - last-resort protocol failure
        traceback.print_exc(file=sys.stderr)
        _send({"type": "fatal", "error": "The REPL worker crashed."})
        raise
