# Historical Vyper storage layouts

Recover the storage layout of a particular Standard JSON source bundle with the exact Vyper release installed in a local environment. The command reads standard input and writes JSON to standard output. It checks the requested release against the installed compiler. If you supply a commit hash, it also checks the prefix reported by the compiler.

```sh
/path/to/vyper-env/bin/python -I scripts/vyper-storage-layout/recover_layout.py \
  0.3.10+commit.91361694 contracts/Main.vy < input.json
```

The script calls the compiler's Standard JSON frontend in an empty temporary directory. Imports, targets, EVM settings and allocator positions come from that compilation. Supply the source files and interfaces in the input bundle. The command uses the existing Python environment and requires no network access. For the 0.2.0 release, provision the compiler from its exact tag.

| Vyper versions | Layout source |
| --- | --- |
| 0.1.0b16–0.2.12 | Global variable records and the lock slots assigned during code generation. Composite variables each occupy one hashed root. |
| 0.2.13–0.3.10 | Allocated positions on the compiler's annotated AST. This preserves per-function lock slots on releases that allocate the same key more than once. On 0.3.8–0.3.10 the compiler uses a single slot counter for persistent and transient variables. |
| 0.4.0 prereleases–0.4.1b3 | Native layout before Standard JSON formatting, including initialized module namespaces. Early prereleases supply omitted spans through the allocator's size for the variable. |
| 0.4.1b4 onwards | Request `layout` directly from the compiler's Standard JSON output. |

Leaves contain `type`, `slot` and `n_slots`. A transient namespace is included when the compiler assigns transient storage. The output describes the supplied compilation. Historical Vyper bytecode can be shared by source bundles with different declarations, so the script writes no Sourcify database records.

Run the regression tests in an already provisioned historical compiler environment with `/path/to/vyper-env/bin/python -m unittest discover -s scripts/vyper-storage-layout`.
