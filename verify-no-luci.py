#!/usr/bin/env python3
"""Fail closed on LuCI packages in a resolved .config or image package manifest."""
import argparse
import re
from pathlib import Path


def check(path):
    text = path.read_text(encoding='utf-8')
    if path.name == '.config' or path.suffix == '.config':
        packages = re.findall(r'^CONFIG_PACKAGE_([^=]+)=[ym]$', text, re.M)
    else:
        lines = [line.strip() for line in text.splitlines() if line.strip()]
        if not lines or any(not re.match(r'^[\w.+-]+\s+-\s+\S+', line) for line in lines):
            raise ValueError(f'{path}: expected a nonempty OpenWrt image .manifest (name - version)')
        packages = [line.split()[0] for line in lines]
    if not packages:
        raise ValueError(f'{path}: no selected packages; refusing an empty check')
    forbidden = sorted(p for p in packages if p == 'default-settings' or p.startswith('luci'))
    if forbidden:
        raise ValueError(f'{path}: forbidden packages: {", ".join(forbidden)}')
    return len(packages)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('files', type=Path, nargs='+')
    args = parser.parse_args()
    failed = False
    for path in args.files:
        try:
            print(f'PASS {path}: {check(path)} packages checked')
        except (ValueError, OSError) as exc:
            print(f'FAIL {exc}')
            failed = True
    raise SystemExit(1 if failed else 0)


if __name__ == '__main__':
    main()
