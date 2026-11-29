"""Run this suite separately in each historical Vyper environment."""

import copy
import json
import subprocess
import sys
import unittest
from pathlib import Path

import vyper
from recover_layout import check_version, compiler_version, recover

RELEASE = vyper.__version__
VERSION = compiler_version(RELEASE)[0]
HISTORICAL = VERSION < compiler_version("0.4.1b4")[0]
MODULES = VERSION[:3] >= (0, 4, 0)


def bundle(source, **settings):
    return {
        "language": "Vyper",
        "sources": {"Main.vy": {"content": source}},
        "settings": settings,
    }


class VersionTests(unittest.TestCase):
    def test_prerelease_spellings(self):
        for long, short in (("alpha", "a"), ("beta", "b"), ("rc", "rc")):
            self.assertEqual(
                compiler_version(f"v0.4.0-{long}.2+commit.1234567"),
                compiler_version(f"0.4.0{short}2+commit.1234567"),
            )

    def test_mismatched_release_or_commit_fails_without_output(self):
        script = Path(__file__).with_name("recover_layout.py")
        for wrong in ("5.0.0", RELEASE.split("+")[0] + "+commit.deadbeef"):
            run = subprocess.run(
                [sys.executable, "-I", str(script), wrong, "Main.vy"],
                input=json.dumps(bundle("a: uint256")),
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertNotEqual(run.returncode, 0)
            self.assertEqual(run.stdout, "")
            self.assertIn("installed", run.stderr)

    @unittest.skipIf(HISTORICAL, "requires the native Standard JSON formatter")
    def test_native_release_is_outside_the_recovery_range(self):
        with self.assertRaisesRegex(ValueError, "supported releases"):
            check_version(RELEASE)


@unittest.skipUnless(HISTORICAL, "use native Standard JSON from 0.4.1b4")
class LayoutTests(unittest.TestCase):
    def test_allocated_span_and_input_preservation(self):
        data = bundle(
            "items: uint256[3]\nfollowing: address\n", outputSelection={"*": ["abi"]}
        )
        original = copy.deepcopy(data)
        fields = recover(data, "Main.vy", RELEASE)["storage_layout"]
        width = 1 if VERSION[:3] <= (0, 2, 12) else 3
        items = fields["items"]
        self.assertEqual(
            items, {"type": "uint256[3]", "slot": items["slot"], "n_slots": width}
        )
        self.assertEqual(
            fields["following"],
            {"type": "address", "slot": items["slot"] + width, "n_slots": 1},
        )
        self.assertEqual(data, original)

    @unittest.skipUnless(VERSION[:3] >= (0, 3, 2), "requires DynArray")
    def test_dynamic_arrays_and_bounded_bytes(self):
        data = bundle(
            "values: DynArray[uint256[2], 3]\nblob: Bytes[65]\nrest: address\n"
        )
        fields = recover(data, "Main.vy", RELEASE)["storage_layout"]
        first = fields["values"]["slot"]
        # The 0.3.2 allocator used only the element span for a DynArray.
        width = 6 if VERSION[:3] == (0, 3, 2) else 7
        self.assertEqual(
            fields["values"],
            {"type": "DynArray[uint256[2], 3]", "slot": first, "n_slots": width},
        )
        self.assertEqual(
            fields["blob"], {"type": "Bytes[65]", "slot": first + width, "n_slots": 4}
        )
        self.assertEqual(fields["rest"]["slot"], first + width + 4)

    def test_selected_source_and_missing_target(self):
        data = bundle("first: uint256\n")
        data["sources"]["Other.vy"] = {"content": "second: address\n"}
        fields = recover(data, "Other.vy", RELEASE)["storage_layout"]
        self.assertIn("second", fields)
        self.assertNotIn("first", fields)
        with self.assertRaisesRegex(ValueError, "exact source path"):
            recover(data, "Missing.vy", RELEASE)

    @unittest.skipIf(MODULES, "named locks predate 0.4")
    def test_mapping_and_actual_lock_allocations(self):
        mapping = (
            "map(address, map(address, uint256))"
            if VERSION[:3] < (0, 2, 0)
            else "HashMap[address, HashMap[address, uint256]]"
        )
        visibility = "public" if VERSION[:3] < (0, 2, 0) else "external"
        code = f"# @nonreentrant('comment')\nledger: {mapping}\n"
        for name in ("one", "two"):
            code += f"\n@{visibility}\n@nonreentrant('real')\ndef {name}():\n    pass\n"
        if VERSION > compiler_version("0.1.0b16")[0]:
            code = '''"""@nonreentrant('phantom')"""\n''' + code
        storage = recover(bundle(code), "Main.vy", RELEASE)["storage_layout"]
        self.assertEqual(
            storage["ledger"],
            {
                "type": "HashMap[address, HashMap[address, uint256]]",
                "slot": storage["ledger"]["slot"],
                "n_slots": 1,
            },
        )
        locks = {
            k: v["slot"] for k, v in storage.items() if k.startswith("nonreentrant.")
        }
        if (0, 2, 15) <= VERSION[:3] <= (0, 3, 0):
            self.assertEqual(
                set(locks), {"nonreentrant.real@one", "nonreentrant.real@two"}
            )
            self.assertNotEqual(
                locks["nonreentrant.real@one"], locks["nonreentrant.real@two"]
            )
        else:
            self.assertEqual(set(locks), {"nonreentrant.real"})

    @unittest.skipUnless(
        (0, 3, 8) <= VERSION[:3] <= (0, 3, 10), "requires historical transient storage"
    )
    def test_shared_counter_and_fork_specific_lock(self):
        code = "a: uint256\nscratch: transient(uint256)\nb: uint256\n@external\n@nonreentrant('guard')\ndef callme():\n    pass\n"
        layout = recover(bundle(code, evmVersion="cancun"), "Main.vy", RELEASE)
        storage, transient = (
            layout["storage_layout"],
            layout["transient_storage_layout"],
        )
        self.assertEqual(transient["scratch"]["slot"], storage["a"]["slot"] + 1)
        self.assertEqual(storage["b"]["slot"], transient["scratch"]["slot"] + 1)
        self.assertIn("nonreentrant.guard", transient)
        paris = recover(
            bundle(
                code.replace("scratch: transient(uint256)\n", ""), evmVersion="paris"
            ),
            "Main.vy",
            RELEASE,
        )
        self.assertNotIn("transient_storage_layout", paris)
        self.assertIn("nonreentrant.guard", paris["storage_layout"])

    @unittest.skipUnless(MODULES, "requires initialized modules")
    def test_same_named_structs_in_initialized_modules(self):
        data = bundle(
            "import left\nimport right\ninitializes: left\ninitializes: right\nowner: address\n"
        )
        for name, members in (
            ("left", "    a: uint256\n"),
            ("right", "    b: address\n    c: uint256\n"),
        ):
            data["sources"][name + ".vy"] = {
                "content": "struct Pair:\n" + members + "pairs: Pair[2]\n"
            }
        layout = recover(data, "Main.vy", RELEASE)
        fields = layout["storage_layout"]
        left, right = fields["left"]["pairs"], fields["right"]["pairs"]
        self.assertIn(left["type"], {"Pair[2]", "Pair declaration object[2]"})
        self.assertEqual(
            left, {"type": left["type"], "slot": left["slot"], "n_slots": 2}
        )
        self.assertEqual(
            right, {"type": left["type"], "slot": left["slot"] + 2, "n_slots": 4}
        )
        self.assertNotIn("type_definitions", layout)


if __name__ == "__main__":
    unittest.main()
