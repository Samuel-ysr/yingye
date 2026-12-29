import json
import sys
import tempfile
from pathlib import Path
from unittest.mock import Mock
from io import BytesIO

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import ai

with tempfile.TemporaryDirectory() as tmp:
    ai._CONF = Path(tmp) / 'private/config.json'
    ai._LEGACY = Path(tmp) / 'old.json'
    ai._LEGACY.write_text(json.dumps(dict(key='dummy-key', mode='api')))
    ai._file_key = lambda: 'external-only'
    v = Mock()
    ai._vault = lambda: v
    v.get_password.return_value = ''
    try:
        ai.configure({}, 'save')
        raise AssertionError('unverified migration')
    except RuntimeError:
        assert 'dummy-key' in ai._LEGACY.read_text()
    v.get_password.side_effect = lambda *_: v.set_password.call_args.args[-1]
    ai.configure({}, 'save')
    assert ai.load_settings()['key'] == 'dummy-key'
    assert 'dummy-key' not in ai._LEGACY.read_text() + ai._CONF.read_text()
    ai._open = Mock(return_value=BytesIO(b'{"choices":[{"message":{"content":"OK"}}]}'))
    for addr in ['https://other.invalid','http://insecure.invalid']:
        try:
            ai.configure(dict(base_url=addr), 'test')
            raise AssertionError('unsafe endpoint')
        except ValueError:
            ai._open.assert_not_called()
    ai.configure(dict(model='testmodel'), 'test')
    body = json.loads(ai._open.call_args.args[0].data)
    assert body['model'] == 'testmodel' and body['messages'][0]['content'] == 'Reply OK'
    assert ai.load_settings()['model'] != 'testmodel'
    ai.configure(dict(mode='rules'), 'save')
    assert not ai.available()
    ai.configure({}, 'delete')
    v.delete_password.assert_called_once()
    assert not ai.load_settings()['key']
print('Desktop AI settings OK')
