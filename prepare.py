#!/usr/bin/env python3
"""Prepare a fresh Linux LEDE checkout; never changes a router or bootloader."""
import argparse
import json
import re
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent
LOCK = json.loads((ROOT / 'sources.lock.json').read_text(encoding='utf-8'))


def run(*args, cwd):
    subprocess.run(args, cwd=cwd, check=True)


def strip_defaults(text):
    # Drop GUI packages and Lean's defaults package, which can configure LuCI.
    return re.sub(r'(?<![\w-])(?:luci(?:-[\w-]+)?|default-settings)(?![\w-])', '', text)


def selected_gui(text):
    return re.findall(r'^CONFIG_PACKAGE_(luci(?:[\w-]*)|default-settings)=[ym]$', text, re.M)


def disable_gui(text):
    return re.sub(r'^CONFIG_PACKAGE_(luci[\w-]*|default-settings)=[ym]$',
                  r'# CONFIG_PACKAGE_\1 is not set', text, flags=re.M)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('checkout', type=Path, help='New, non-existing path on a Linux filesystem')
    args = parser.parse_args()
    if __import__('platform').system() != 'Linux':
        parser.error('LEDE requires a Linux build host. Windows/NTFS is not supported.')
    for tool in ('git', 'make', 'gcc', 'g++', 'rsync', 'file', 'unzip', 'perl'):
        if not shutil.which(tool):
            parser.error(f'Missing build prerequisite: {tool}')
    dest = args.checkout.resolve()
    if dest.exists():
        parser.error('Refusing to modify an existing checkout. Choose a new directory.')
    dest.parent.mkdir(parents=True, exist_ok=True)
    run('git', 'init', str(dest), cwd=dest.parent)
    run('git', 'remote', 'add', 'origin', LOCK['lede']['repo'], cwd=dest)
    run('git', 'fetch', '--depth=1', 'origin', LOCK['lede']['commit'], cwd=dest)
    run('git', 'checkout', '--detach', 'FETCH_HEAD', cwd=dest)
    target = dest / 'include/target.mk'
    original = target.read_text()
    target.write_text(strip_defaults(original))
    # Additional target defaults may select LuCI; fail if Kconfig later forces it.
    run('./scripts/feeds', 'update', '-a', cwd=dest)
    run('./scripts/feeds', 'install', '-a', cwd=dest)
    feed_lock = {}
    for feed in sorted((dest / 'feeds').iterdir()):
        if feed.is_dir() and (feed / '.git').exists():
            # Inherit stdio, write exact revisions into files rather than pipe capture.
            revision_file = dest / f'feed-{feed.name}.revision'
            with revision_file.open('w') as output:
                subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=feed, stdout=output, check=True)
            feed_lock[feed.name] = revision_file.read_text().strip()
    (dest / 'resolved-feeds.json').write_text(json.dumps(feed_lock, indent=2) + '\n')
    config = dest / '.config'
    config.write_text((ROOT / 'cr6606-no-luci.seed').read_text())
    for _ in range(4):
        run('make', 'defconfig', cwd=dest)
        text = config.read_text()
        if not selected_gui(text):
            break
        config.write_text(disable_gui(text))
    else:
        raise SystemExit('LuCI/default-settings is forced by dependencies; review .config. No image built.')
    required = 'CONFIG_TARGET_ramips_mt7621_DEVICE_xiaomi_mi-router-cr6606=y'
    if required not in config.read_text().splitlines():
        raise SystemExit('CR6606 target not selected or unsupported at this revision.')
    shutil.copy2(ROOT / 'sources.lock.json', dest / 'port-sources.lock.json')
    print(f'Prepared: {dest}\nFeeds resolved in resolved-feeds.json. This is an SSH-only baseline, not a GUI port.')
    print('Next: make download -j8 && make -j$(nproc) V=s')
    print('Then verify every CR6606 .manifest with verify-no-luci.py before device testing.')


if __name__ == '__main__':
    main()
