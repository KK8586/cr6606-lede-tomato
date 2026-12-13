#!/usr/bin/env python3
"""Check built root directory for known LuCI paths and stage-1 manager files."""
import argparse
from pathlib import Path

p = argparse.ArgumentParser(description=__doc__)
p.add_argument('root', type=Path)
p.add_argument('--manager', action='store_true')
a = p.parse_args()
root = a.root
if not (root / 'etc/openwrt_release').is_file():
    p.error('Not an OpenWrt root filesystem directory')
for name in ('usr/lib/lua/luci', 'usr/share/luci', 'www/luci-static', 'www/cgi-bin/luci'):
    if (root / name).exists() or (root / name).is_symlink():
        raise SystemExit(f'Forbidden LuCI rootfs path: {name}')
for base in ('usr/libexec/rpcd', 'usr/share/rpcd/acl.d'):
    if any('luci' in x.name.lower() for x in (root / base).glob('*')):
        raise SystemExit(f'LuCI RPC files remain in {base}')
if a.manager:
    for name in ('usr/libexec/rpcd/tomato.manager', 'etc/init.d/tomato-manager',
                 'etc/uci-defaults/90-tomato-manager', 'etc/hotplug.d/iface/90-tomato-manager',
                 'usr/share/rpcd/acl.d/tomato-manager.json', 'www/tomato-manager/index.html',
                 'www/tomato-manager/app.js', 'www/tomato-manager/style.css'):
        if not (root / name).is_file() or (root / name).stat().st_size == 0:
            raise SystemExit(f'Missing manager rootfs file: {name}')
    config = root / 'etc/config/uhttpd'
    if config.is_file() and 'luci' in config.read_text().lower():
        raise SystemExit('Stock uhttpd config still references LuCI')
print('Known LuCI paths absent; required manager files checked' if a.manager else 'Known LuCI paths absent')
print('This directory check does not audit retained device overlay or prove device boot.')
