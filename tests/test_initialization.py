"""Exercise the real defaults script with a fake UCI/init environment on Linux."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

SOURCE = Path(__file__).resolve().parents[1] / 'package/tomato-manager/files/90-tomato-manager'

@unittest.skipUnless(os.name == 'posix', 'Shell behavior runs on Linux CI')
class InitializationTests(unittest.TestCase):
    def run_script(self, fail=False, count=1, user='root'):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'uci').write_text('''#!/bin/sh
case "$*" in
  '-q show rpcd')
    i=0; while [ "$i" -lt "$COUNT" ]; do echo "rpcd.login$i=login"; i=$((i+1)); done ;;
  '-q get rpcd.@login[0].username') echo "$LOGIN_USER" ;;
  '-q get rpcd.@login[0].password') echo '$p$root' ;;
  '-q get rpcd.@login[0].read'|'-q get rpcd.@login[0].write')
    if [ -f "$STATE" ]; then echo tomato-manager; else echo '*'; fi ;;
  '-q batch')
    while IFS= read -r line; do :; done
    [ "$FAIL_BATCH" = 1 ] && exit 1
    touch "$STATE" ;;
  *) exit 1 ;;
esac
''')
            (root / 'init').write_text('#!/bin/sh\necho "$*" >> "$TRACE"\n')
            for name in ('uci', 'init'):
                (root / name).chmod(0o755)
            script = SOURCE.read_text().replace('/etc/init.d/uhttpd', str(root / 'init') + ' uhttpd')
            script = script.replace('/etc/init.d/tomato-manager', str(root / 'init') + ' manager')
            env = {**os.environ, 'PATH': str(root) + ':' + os.environ['PATH'],
                   'STATE': str(root / 'state'), 'TRACE': str(root / 'trace'),
                   'FAIL_BATCH': '1' if fail else '0', 'COUNT': str(count), 'LOGIN_USER': user}
            result = subprocess.run(['sh'], input=script, text=True, env=env, capture_output=True)
            return result.returncode, (root / 'trace').read_text()

    def test_success_enables_manager_after_restricting_acl(self):
        code, trace = self.run_script()
        self.assertEqual(code, 0)
        self.assertIn('uhttpd disable', trace)
        self.assertTrue(trace.endswith('manager enable\n'))

    def test_failure_does_not_enable_manager(self):
        for options in ({'fail': True}, {'count': 2}, {'user': 'guest'}):
            with self.subTest(options=options):
                code, trace = self.run_script(**options)
                self.assertNotEqual(code, 0)
                self.assertNotIn('manager enable', trace)
                self.assertIn('manager disable', trace)

if __name__ == '__main__':
    unittest.main()
