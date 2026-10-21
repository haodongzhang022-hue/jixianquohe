# -*- coding: utf-8 -*-
import sys, json
sys.path.insert(0, r'E:/CNBcool/local-agent/review')
import review_relay
rv = review_relay.ReviewRelay(root_dir=r'E:/CNBcool')
print('has_post_or_issue', hasattr(rv, 'post_or_issue'))
ok, detail = rv._cnb(['pulls', 'list-pulls', '--repo', 'dongdongxiaozu/jixianquohe', '--state', 'open'])
print('cnb_read_ok', ok, detail[:80])
ok2, det2, ch2 = rv.post_or_issue('自测占位（不落到真实仓）', repo='dongdongxiaozu/__nonexistent_selftest__', pr=999)
print('fallback_path', ok2, ch2, det2[:120])
ok3, det3 = rv.post_comment('x', repo=None, pr=1)
print('no_target', ok3, det3[:60])