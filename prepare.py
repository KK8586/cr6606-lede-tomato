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


def gui_recipe(path, text):
    return (path.parent.name.startswith('luci')
            or path.parent.name == 'default-settings'
            or bool(re.search(r'^\s*include\s+[^\n]*luci\.mk', text, re.M))
            or bool(re.search(r'^\s*define\s+Package/(?:luci[\w-]*|default-settings)(?:\s|/|$)', text, re.M)))


def exclude_gui_recipes(dest):
    # Only operate inside the fresh checkout created by this invocation.
    # Resolve feed symlinks to avoid renaming the same recipe twice.
    recipes = set()
    for base in (dest / 'package', dest / 'feeds'):
        for path in base.rglob('Makefile'):
            resolved = path.resolve()
            if not resolved.is_relative_to(dest):
                raise RuntimeError(f'Recipe outside checkout: {path}')
            if resolved.is_file():
                recipes.add(resolved)
    disabled = []
    for path in sorted(recipes):
        if gui_recipe(path, path.read_text(encoding='utf-8', errors='replace')):
            backup = path.with_name('Makefile.no-luci')
            if backup.exists():
                raise RuntimeError(f'Refusing to overwrite {backup}')
            path.rename(backup)
            disabled.append(str(path.relative_to(dest)))
    (dest / 'excluded-gui-recipes.json').write_text(json.dumps(disabled, indent=2) + '\n')
    print(f'Excluded {len(disabled)} GUI recipes before Kconfig generation', flush=True)
    # feeds install has already generated metadata. Preserve it for diagnosis,
    # and force regeneration without the excluded GUI recipes.
    cache = dest / 'tmp'
    quarantine = dest / 'tmp.before-no-luci'
    if cache.exists():
        if quarantine.exists():
            raise RuntimeError(f'Refusing to overwrite {quarantine}')
        cache.rename(quarantine)


def checked_defconfig(dest):
    log = dest / 'defconfig-check.log'
    with log.open('w', encoding='utf-8') as output:
        result = subprocess.run(['make', 'defconfig'], cwd=dest,
                                stdout=output, stderr=subprocess.STDOUT)
    text = log.read_text(encoding='utf-8', errors='replace')
    print(text, flush=True)
    if result.returncode or re.search(r'(?im)(recursive dependency detected|(?:^|:)\s*error:)', text):
        raise SystemExit('Kconfig generation failed; inspect defconfig-check.log. No image built.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('checkout', type=Path, help='New, non-existing path on a Linux filesystem')
    parser.add_argument('--with-manager', action='store_true', help='Include experimental independent manager')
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
    if args.with_manager:
        shutil.copytree(ROOT / 'package/tomato-manager', dest / 'package/tomato-manager')
        # Remove even inactive stock references to the old GUI from clean images.
        http_config = dest / 'package/network/services/uhttpd/files/uhttpd.config'
        lines = http_config.read_text().splitlines()
        http_config.write_text('\n'.join(line for line in lines if 'luci' not in line.lower()) + '\n')
    exclude_gui_recipes(dest)
    config = dest / '.config'
    seed = (ROOT / 'cr6606-no-luci.seed').read_text()
    if args.with_manager:
        seed += '\nCONFIG_PACKAGE_tomato-manager=y\n'
    config.write_text(seed)
    for _ in range(4):
        checked_defconfig(dest)
        text = config.read_text()
        if not selected_gui(text):
            break
        config.write_text(disable_gui(text))
    else:
        raise SystemExit('LuCI/default-settings is forced by dependencies; review .config. No image built.')
    required = 'CONFIG_TARGET_ramips_mt7621_DEVICE_xiaomi_mi-router-cr6606=y'
    if required not in config.read_text().splitlines():
        raise SystemExit('CR6606 target not selected or unsupported at this revision.')
    if args.with_manager and 'CONFIG_PACKAGE_tomato-manager=y' not in config.read_text().splitlines():
        raise SystemExit('Experimental manager was not selected. No image built.')
    shutil.copy2(ROOT / 'sources.lock.json', dest / 'port-sources.lock.json')
    mode = 'experimental manager stage 1' if args.with_manager else 'SSH-only baseline'
    print(f'Prepared: {dest}\nFeeds resolved in resolved-feeds.json. Mode: {mode}; no device test performed.')
    print('Next: make download -j8 && make -j$(nproc) V=s')
    print('Then verify every CR6606 .manifest with verify-no-luci.py before device testing.')


if __name__ == '__main__':
    main()
