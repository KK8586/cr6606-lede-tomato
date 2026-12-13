#!/usr/bin/env python3
"""Host-only regression tests; these do not compile or boot firmware."""
import importlib.util
import tempfile
import unittest
from pathlib import Path
import prepare

spec = importlib.util.spec_from_file_location('verify', Path(__file__).with_name('verify-no-luci.py'))
verify = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verify)


class Checks(unittest.TestCase):
    def test_defaults_preserve_routing(self):
        src = 'DEFAULT_PACKAGES.router:=dnsmasq-full luci luci-app-ddns default-settings firewall4\n'
        result = prepare.strip_defaults(src)
        self.assertNotIn('luci', result)
        self.assertNotIn('default-settings', result)
        self.assertIn('dnsmasq-full', result)
        self.assertIn('firewall4', result)

    def test_config_disable(self):
        src = 'CONFIG_PACKAGE_luci-base=y\nCONFIG_PACKAGE_luci-app-ddns=m\nCONFIG_PACKAGE_uci=y\n'
        result = prepare.disable_gui(src)
        self.assertEqual(prepare.selected_gui(result), [])
        self.assertIn('CONFIG_PACKAGE_uci=y', result)

    def test_manifest_rejects_and_accepts(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'image.manifest'
            for content in ('', 'invalid', 'luci-base - 1\n', 'default-settings - 1\n'):
                path.write_text(content)
                with self.assertRaises(ValueError):
                    verify.check(path)
            path.write_text('base-files - 1\nuci - 2\n')
            self.assertEqual(verify.check(path), 2)

    def test_config_rejects_module(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / '.config'
            path.write_text('CONFIG_PACKAGE_luci-base=m\nCONFIG_PACKAGE_uci=y\n')
            with self.assertRaises(ValueError):
                verify.check(path)


if __name__ == '__main__':
    unittest.main()
