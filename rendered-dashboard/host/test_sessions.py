import json, os, tempfile, time, unittest
import mch_sessions as m

def client(**k):
    return {'id': 'a', 'username': 'A', 'status': 'Running', 'inWorld': True, 'autoAfk': True, 'startMode': 'script', 'afk': {'active': True}, **k}

class Sessions(unittest.TestCase):
    def setUp(self):
        d = tempfile.mkdtemp()
        self.path = d + '/.accounts.json'
        m.REPORT = d + '/accounts.json'
        json.dump({'version': 0, 'accounts': {'A': {'msaApplicationConfig': {'clientId': 'c', 'scope': 'x MBI_SSL', 'environment': 'LIVE'},
            'msaToken': {'accessToken': 'old', 'refreshToken': 'r1', 'expireTimeMs': 0},
            'javaXstsToken': {'expireTimeMs': int((time.time() + 60) * 1000)},
            'xblUserToken': {'expireTimeMs': int((time.time() + 86400) * 1000)}}}}, open(self.path, 'w'))
        m.stores = lambda: {'a': self.path}
        m.health.clear(); m.down.clear(); m.errored.clear(); m.last_alerts.clear()
        self.real = (m.refresh_msa, m.check_xbox)
        m.refresh_msa = lambda c, t: {'access_token': 'new', 'refresh_token': 'r2', 'expires_in': 86400}
        m.check_xbox = lambda c, a: None
    def tearDown(self):
        m.refresh_msa, m.check_xbox = self.real
    def account(self):
        return json.load(open(self.path))['accounts']['A']
    def rows(self):
        return json.load(open(m.REPORT))['accounts']
    def test_renew_rotates_and_drops_cache(self):
        m.diagnose('a', 'test')
        a = self.account()
        self.assertEqual(a['msaToken']['refreshToken'], 'r2')
        self.assertNotIn('javaXstsToken', a); self.assertNotIn('xblUserToken', a)
        self.assertTrue(m.health['a']['ok'])
    def test_before_start_drops_only_expiring(self):
        m.before_start('a', time.time())
        a = self.account()
        self.assertNotIn('javaXstsToken', a); self.assertIn('xblUserToken', a)
    def test_dead_refresh_token_alerts_owner_at_once(self):
        def dead(c, t): raise m.AuthError('Microsoft sign-in refused (400 invalid_grant)', dead=True)
        m.refresh_msa = dead
        m.diagnose('a', 'test')
        m.tick([client(status='Error', inWorld=None)], {}, time.time())
        row = self.rows()[0]
        self.assertTrue(row['needsOwner']); self.assertIn('Only the account owner', row['alert'])
        self.assertEqual(self.account()['msaToken']['refreshToken'], 'r1')
    def test_one_transient_failure_is_quiet(self):
        def flaky(c, a): raise m.AuthError('Xbox Live sign-in refused (503)', transient=True)
        m.check_xbox = flaky
        now = time.time()
        m.diagnose('a', 'test', now)
        m.tick([client()], {}, now)          # back in world clears it
        self.assertIsNone(self.rows()[0]['alert'])
    def test_down_too_long_alerts_and_recovery_clears(self):
        now = time.time(); c = client(status='Starting', inWorld=None)
        m.tick([c], {'a': {}}, now); self.assertIsNone(self.rows()[0]['alert'])
        m.tick([c], {'a': {}}, now + 800); self.assertIn('down for', self.rows()[0]['alert'])
        m.tick([client()], {'a': {}}, now + 810); self.assertIsNone(self.rows()[0]['alert'])
    def test_stopped_client_is_refreshed_without_starting(self):
        m.tick([client(status='Stopped', autoAfk=False, inWorld=None)], {}, time.time())
        self.assertEqual(self.account()['msaToken']['refreshToken'], 'r2')
        self.assertIsNone(self.rows()[0]['alert'])

    def test_brief_error_is_quiet_but_a_lasting_one_alerts(self):
        now = time.time(); c = client(status='Error', autoAfk=False, inWorld=None)
        m.tick([c], {}, now); self.assertIsNone(self.rows()[0]['alert'])
        m.tick([c], {}, now + 70); self.assertIn('failed to start', self.rows()[0]['alert'])

    def test_xbox_outage_keeps_cached_tokens(self):
        def down(c, a): raise m.AuthError('Xbox Live sign-in unreachable (URLError)', transient=True)
        m.check_xbox = down
        m.diagnose('a', 'test')
        a = self.account()
        self.assertIn('xblUserToken', a); self.assertEqual(a['msaToken']['refreshToken'], 'r2')

    def test_lost_account_selection_is_restored_before_a_start(self):
        root = tempfile.mkdtemp()
        os.makedirs(root + '/default'); os.makedirs(root + '/last')
        path = root + '/default/.accounts.json'
        os.rename(self.path, path); m.stores = lambda: {'a': path}
        last = root + '/last/.accounts.json'
        json.dump({'accounts': {'latest': []}, 'version': 0}, open(last, 'w'))
        m.before_start('a', time.time())
        self.assertEqual(json.load(open(last))['accounts']['latest'], [{'provider': 'default', 'name': 'A'}])

if __name__ == '__main__':
    unittest.main()
