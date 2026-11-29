"""Read historical storage positions from an already installed Vyper compiler."""

import argparse
import json
import os
import re
import sys
import tempfile
from pathlib import PurePosixPath
from unittest.mock import patch

import vyper
from vyper import compiler
from vyper.cli import vyper_json


def compiler_version(text):
    match = re.fullmatch(
        r"v?(\d+)\.(\d+)\.(\d+)(?:(a|b|rc)(\d+))?(?:\+commit\.([0-9a-f]{7,40}))?",
        text.strip()
        .replace("-alpha.", "a")
        .replace("-beta.", "b")
        .replace("-rc.", "rc"),
    )
    if not match:
        raise ValueError("unrecognized Vyper version: " + text)
    major, minor, micro, stage, number, commit = match.groups()
    order = {"a": 0, "b": 1, "rc": 2, None: 3}
    return (int(major), int(minor), int(micro), order[stage], int(number or 0)), commit


def check_version(requested):
    version, commit = compiler_version(requested)
    actual, _ = compiler_version(vyper.__version__)
    if actual != version:
        raise ValueError(f"requested {requested}, installed {vyper.__version__}")
    if commit:
        reported = getattr(vyper, "__commit__", "").strip()
        if not re.fullmatch(r"[0-9a-f]{7,40}", reported) or not (
            reported.startswith(commit) or commit.startswith(reported)
        ):
            raise ValueError(
                "compiler commit mismatch: installed " + (reported or "commit unknown")
            )
    if not compiler_version("0.1.0b16")[0] <= version < compiler_version("0.4.1b4")[0]:
        raise ValueError("supported releases are 0.1.0b16 through 0.4.1b3")
    return version[:3]


def type_label(typ):
    # Historical mapping reprs reverse or repeat their arguments.
    kind = type(typ).__name__.lower()
    if "mapping" in kind or kind == "hashmapt":
        key = typ.keytype if hasattr(typ, "keytype") else typ.key_type
        value = typ.valuetype if hasattr(typ, "valuetype") else typ.value_type
        return f"HashMap[{type_label(key)}, {type_label(value)}]"
    if "struct" in kind:
        return getattr(typ, "name", None) or typ._id
    if "array" in kind and hasattr(typ, "value_type"):
        count = getattr(typ, "length", None) or getattr(typ, "count", None)
        if count is not None:
            if kind.startswith(("dynamic", "darray")):
                return f"DynArray[{type_label(typ.value_type)}, {count}]"
            return f"{type_label(typ.value_type)}[{count}]"
    if hasattr(typ, "subtype") and hasattr(typ, "count"):
        return f"{type_label(typ.subtype)}[{typ.count}]"
    return str(typ)


def entry(typ, slot, words):
    return {"type": typ, "slot": slot, "n_slots": words}


def global_layout(context):
    # Composites use one hashed root per variable through 0.2.12.
    storage = {
        name: entry(type_label(record.typ), record.pos, 1)
        for name, record in context._globals.items()
    }
    for key, slot in context._nonrentrant_keys.items():
        storage["nonreentrant." + key] = entry("nonreentrant lock", slot, 1)
    return {"storage_layout": storage}


def beta_layout(code, interface_codes, **kwargs):
    from vyper.parser import parser
    from vyper.parser.global_context import GlobalContext

    try:
        from vyper.ast import parse_to_ast
    except ImportError:  # 0.1.0b16
        from vyper.ast_utils import parse_to_ast
    tree = parse_to_ast(code)
    contexts = []
    build = GlobalContext.get_global_context

    def record(nodes, *args, **kw):
        context = build(nodes, *args, **kw)
        if nodes is tree:
            contexts.append(context)
        return context

    # The beta allocator assigns lock positions during code generation.
    with patch.object(GlobalContext, "get_global_context", record):
        parser.parse_tree_to_lll(tree, code, interface_codes=interface_codes)
    (context,) = contexts
    return global_layout(context)


def annotated_layout(data, version):
    # Evaluating storage_layout applies overrides and assigns positions.
    # In 0.2.13-15 this phase runs when requesting the folded AST itself.
    getattr(data, "storage_layout", None)
    module = data.vyper_module_folded
    storage, transient = {}, {}
    locks = {}
    for node in module.body:
        kind = type(node).__name__
        if kind == "FunctionDef":
            func = node._metadata["type"]
            position = getattr(func, "reentrancy_key_position", None)
            if position is not None and func.nonreentrant is not None:
                locks.setdefault(func.nonreentrant, []).append(
                    (node.name, position.position)
                )
            continue
        if kind not in ("AnnAssign", "VariableDecl"):
            continue
        modifier = getattr(getattr(node.annotation, "func", None), "id", None)
        if (
            modifier in ("immutable", "constant")
            or getattr(node, "is_constant", False)
            or getattr(node, "is_immutable", False)
        ):
            continue
        metadata = node.target._metadata
        info = metadata.get("varinfo")
        typ = info.typ if info is not None else metadata["type"]
        position = info.position if info is not None else typ.position
        words = getattr(typ, "storage_size_in_words", None)
        if words is None:
            words = (typ.size_in_bytes + 31) // 32
        namespace = transient if getattr(node, "is_transient", False) else storage
        namespace[node.target.id] = entry(type_label(typ), position.position, words)

    if version <= (0, 2, 14):
        _ = data.lll_nodes
        for key, slot in data.global_ctx._nonrentrant_keys.items():
            storage["nonreentrant." + key] = entry("nonreentrant lock", slot, 1)
    lock_namespace = storage
    if version >= (0, 3, 8):
        from vyper.evm.opcodes import version_check

        if version_check(begin="cancun"):
            lock_namespace = transient
    for key, functions in locks.items():
        shared = len({slot for _, slot in functions}) == 1
        for name, slot in functions:
            label = "nonreentrant." + key + ("" if shared else "@" + name)
            lock_namespace[label] = entry("nonreentrant lock", slot, 1)
    result = {"storage_layout": storage}
    if transient:
        result["transient_storage_layout"] = transient
    return result


def complete_spans(namespace, module):
    # Some 0.4.0 prereleases omit n_slots. Follow the initialized module
    # instances from this compilation to read the allocator's own size.
    for node in module.body:
        if type(node).__name__ == "InitializesDecl":
            info = node._metadata["initializes_info"].module_info
            if info.alias in namespace:
                complete_spans(namespace[info.alias], info.module_node)
        elif type(node).__name__ == "VariableDecl" and node.target.id in namespace:
            leaf = namespace[node.target.id]
            if "n_slots" not in leaf:
                leaf["n_slots"] = node.target._metadata["varinfo"].get_size()
    for leaf in namespace.values():
        if leaf.get("type") == "nonreentrant lock":
            leaf.setdefault("n_slots", 1)
        if isinstance(leaf.get("slot"), int) and "n_slots" not in leaf:
            raise ValueError("missing storage allocation size")


def recover(input_json, target, requested):
    version = check_version(requested)
    if target not in input_json["sources"]:
        raise ValueError("target must be an exact source path in the input")

    def layout(data):
        if version < (0, 2, 13):
            _ = data.lll_nodes
            return global_layout(data.global_ctx)
        if version < (0, 4, 0):
            return annotated_layout(data, version)
        native = data.storage_layout
        result = {
            k: native[k]
            for k in ("storage_layout", "transient_storage_layout")
            if k in native
        }
        for namespace in result.values():
            complete_spans(namespace, data.annotated_vyper_module)
        return result

    selection = {target: ["layout"]}
    if version < (0, 4, 0):
        # These formatters index outputSelection for every source, including dependencies.
        selection = {p: ["ast"] for p in input_json["sources"]}
        selection[target] = ["layout"]
    input_json = {
        **input_json,
        "settings": {**input_json.get("settings", {}), "outputSelection": selection},
    }

    def raise_error(path, error, component):
        raise ValueError(f"{path} ({component}): {error}") from error

    formatter = beta_layout if version < (0, 2, 0) else layout
    output = patch.dict(compiler.OUTPUT_FORMATS, {"layout": formatter})
    translation = patch.dict(vyper_json.TRANSLATE_MAP, {"layout": "layout"})
    with output, translation:
        results, _ = vyper_json.compile_from_input_dict(
            input_json, exc_handler=raise_error
        )
    # The compiler changes its result keys from strings to paths in 0.4.0.
    (result,) = [
        value
        for path, value in results.items()
        if PurePosixPath(path) == PurePosixPath(target)
    ]
    return result["layout"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "version", help="expected Vyper release, optionally with +commit.<hash>"
    )
    parser.add_argument(
        "target", help="source path in the Standard JSON input on stdin"
    )
    args = parser.parse_args()
    try:
        source_input = json.load(sys.stdin)
        with tempfile.TemporaryDirectory() as directory:
            initial_directory = os.getcwd()
            try:
                os.chdir(directory)
                result = recover(source_input, args.target, args.version)
            finally:
                os.chdir(initial_directory)
        print(json.dumps(result))
    except (ValueError, KeyError) as error:
        parser.exit(1, f"{type(error).__name__}: {error}\n")
