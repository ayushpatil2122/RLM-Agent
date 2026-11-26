from __future__ import annotations

import unittest

from agent import (
    Budget,
    ReplClient,
    RLMRunner,
    RunSettings,
    parse_action,
)
from openrouter import ModelResponse


class FakeClient:
    def __init__(self, contents: list[str]) -> None:
        self.contents = list(contents)
        self.calls: list[list[dict[str, str]]] = []

    def chat(self, messages, **_kwargs):
        self.calls.append(messages)
        if not self.contents:
            return ModelResponse(
                content='{"action":"final","answer":"done"}',
                usage={"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
            )
        content = self.contents.pop(0)
        return ModelResponse(
            content=content,
            usage={"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
            finish_reason="stop",
        )


class ParseActionTests(unittest.TestCase):
    def test_fenced_json(self):
        action = parse_action(
            'Here is my move:\n```json\n{"action":"final","answer":"Hello"}\n```'
        )
        self.assertEqual(action, {"type": "final", "answer": "Hello"})

    def test_code_action(self):
        action = parse_action('{"action":"python","code":"print(len(context))"}')
        self.assertEqual(action["type"], "python")
        self.assertIn("len(context)", action["code"])

    def test_invalid(self):
        self.assertIsNone(parse_action("I will think about it."))


class ReplTests(unittest.TestCase):
    def setUp(self):
        self.settings = RunSettings(model="fake/model", repl_timeout=20)
        self.budget = Budget(max_calls=10)
        self.events = []
        self.repl = ReplClient(
            context="alpha beta gamma\n" * 20,
            question="Find alpha",
            settings=self.settings,
            budget=self.budget,
            subcall_handler=lambda kind, prompt, text: "sub-answer",
            emit=self.events.append,
        )

    def tearDown(self):
        self.repl.close()

    def test_state_and_helpers(self):
        result = self.repl.execute(
            "found = search('alpha')\nprint(len(context), len(found))\nfound[0]['line']"
        )
        self.assertIsNone(result["error"])
        self.assertIn("=> 1", result["output"])
        result = self.repl.execute("scratch['x'] = 41\nscratch['x'] + 1")
        self.assertIsNone(result["error"])
        self.assertIn("=> 42", result["output"])

    def test_unicode_round_trip(self):
        result = self.repl.execute("'café — naïve'")
        self.assertIsNone(result["error"])
        self.assertIn("café — naïve", result["output"])

    def test_import_is_blocked(self):
        result = self.repl.execute("__import__('os').system('echo nope')")
        self.assertIsNotNone(result["error"])
        self.assertIn("SafetyError", result["error"])

    def test_dangerous_attribute_is_blocked(self):
        result = self.repl.execute("().__class__.__bases__")
        self.assertIsNotNone(result["error"])
        self.assertIn("SafetyError", result["error"])


class RecursiveAgentTests(unittest.TestCase):
    def test_recursive_rlm_query(self):
        client = FakeClient(
            [
                '{"action":"python","code":"answer = rlm_query(\'What is the secret?\', context[:200])\\nprint(answer)"}',
                '{"action":"final","answer":"The secret is 42."}',
                '{"action":"final","answer":"A nested agent found: The secret is 42."}',
            ]
        )
        events = []
        budget = Budget(max_calls=10)
        runner = RLMRunner(
            client,
            RunSettings(model="fake/model", max_steps=4, max_depth=2),
            budget,
            events.append,
        )
        answer = runner.run("Find the secret", "The secret is 42. " * 20)
        self.assertEqual(answer, "A nested agent found: The secret is 42.")
        final_events = [event for event in events if event["type"] == "final"]
        self.assertEqual({event["depth"] for event in final_events}, {0, 1})
        self.assertTrue(any(event["type"] == "subagent_start" for event in events))
        self.assertEqual(budget.calls, 3)


if __name__ == "__main__":
    unittest.main()
