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

    def test_gui_recipe_detection(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            luci = root / 'package' / 'luci-base'
            luci.mkdir(parents=True)
            path = luci / 'Makefile'
            path.write_text('define Package/luci-base\nendef\n')
            self.assertTrue(prepare.gui_recipe(path, path.read_text()))
            plain = root / 'package' / 'network'
            plain.mkdir(parents=True)
            path2 = plain / 'Makefile'
            path2.write_text('define Package/firewall4\nendef\n')
            self.assertFalse(prepare.gui_recipe(path2, path2.read_text()))


    def test_exclude_recipes_preserves_backend(self):
        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp).resolve()
            for name in ('luci-app-passwall', 'firewall4'):
                directory = dest / 'package' / name
                directory.mkdir(parents=True)
                (directory / 'Makefile').write_text(f'define Package/{name}\nendef\n')
            (dest / 'feeds').mkdir()
            (dest / 'tmp').mkdir()
            (dest / 'tmp' / 'metadata').write_text('stale')
            prepare.exclude_gui_recipes(dest)
            self.assertFalse((dest / 'package/luci-app-passwall/Makefile').exists())
            self.assertTrue((dest / 'package/luci-app-passwall/Makefile.no-luci').exists())
            self.assertTrue((dest / 'package/firewall4/Makefile').exists())
            self.assertFalse((dest / 'tmp').exists())
            self.assertTrue((dest / 'tmp.before-no-luci/metadata').exists())

    def test_defconfig_reports_kconfig_error_even_on_zero_exit(self):
        from unittest.mock import patch
        def fake_run(*args, **kwargs):
            kwargs['stdout'].write('tmp/.config-package.in:365:error: recursive dependency detected!\n')
            return type('Result', (), {'returncode': 0})()
        with tempfile.TemporaryDirectory() as tmp:
            with patch.object(prepare.subprocess, 'run', side_effect=fake_run):
                with self.assertRaises(SystemExit):
                    prepare.checked_defconfig(Path(tmp))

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
