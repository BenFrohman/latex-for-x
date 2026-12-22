#!/usr/bin/env python3
"""Copy shared/converter.js and shared/symbols.json into web/ so GitHub Pages serves them.

  python3 scripts/sync_web_assets.py          # write web/converter.js and web/symbols.js
  python3 scripts/sync_web_assets.py --check  # exit 1 if the web copies are out of date
"""
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def expected():
    with open(os.path.join(ROOT, "shared", "converter.js"), encoding="utf-8") as fh:
        conv = fh.read()
    with open(os.path.join(ROOT, "shared", "symbols.json"), encoding="utf-8") as fh:
        tables = json.load(fh)
    symbols = ("/* Generated copy of shared/symbols.json. Do not edit; edit shared/symbols.json. */\n"
               "window.LATEX_FOR_X_TABLES = " + json.dumps(tables, ensure_ascii=False) + ";\n")
    return {"web/converter.js": conv, "web/symbols.js": symbols}


def main(argv):
    check = "--check" in argv
    stale = []
    for rel, content in expected().items():
        path = os.path.join(ROOT, rel)
        current = None
        if os.path.exists(path):
            with open(path, encoding="utf-8") as fh:
                current = fh.read()
        if current != content:
            if check:
                stale.append(rel)
            else:
                with open(path, "w", encoding="utf-8") as fh:
                    fh.write(content)
                print("wrote", rel)
    if stale:
        print("out of date: " + ", ".join(stale) + " (run scripts/sync_web_assets.py)")
        return 1
    print("web assets in sync" if check else "done")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
