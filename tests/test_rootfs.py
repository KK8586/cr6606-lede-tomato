from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / 'verify-rootfs.py'

class RootfsChecks(unittest.TestCase):
    def test_rejects_residual_luci_and_missing_manager(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / 'etc').mkdir()
            (root / 'etc/openwrt_release').write_text('DISTRIB_ID=OpenWrt\n')
            def check(*flags):
                return subprocess.run([sys.executable, str(SCRIPT), str(root), *flags],
                                      capture_output=True, text=True).returncode
            self.assertEqual(check(), 0)
            self.assertNotEqual(check('--manager'), 0)
            (root / 'www/cgi-bin').mkdir(parents=True)
            (root / 'www/cgi-bin/luci').write_text('legacy')
            self.assertNotEqual(check(), 0)

    def test_manager_requires_initialization_and_rebind_hooks(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            files = ('etc/openwrt_release', 'usr/libexec/rpcd/tomato.manager',
                     'etc/init.d/tomato-manager', 'etc/uci-defaults/90-tomato-manager',
                     'etc/hotplug.d/iface/90-tomato-manager',
                     'usr/share/rpcd/acl.d/tomato-manager.json',
                     'www/tomato-manager/index.html', 'www/tomato-manager/app.js',
                     'www/tomato-manager/style.css')
            for name in files:
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text('fixture\n')
            def check():
                return subprocess.run([sys.executable, str(SCRIPT), str(root), '--manager'],
                                      capture_output=True, text=True).returncode
            self.assertEqual(check(), 0)
            for name in ('etc/uci-defaults/90-tomato-manager',
                         'etc/hotplug.d/iface/90-tomato-manager'):
                path = root / name
                # Only remove the exact temporary fixture created above.
                path.unlink()
                self.assertNotEqual(check(), 0)
                path.write_text('fixture\n')

if __name__ == '__main__':
    unittest.main()
