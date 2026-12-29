from io import BytesIO
import json
from pathlib import Path
import sys
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import ai

settings = dict(mode='api', base_url='https://example.invalid', model='dummy', key='test-only')
ai.load_settings = lambda: settings
ai._open = Mock(side_effect=lambda *_args, **_kwargs: BytesIO(b'{"choices":[{"message":{"content":"ok"}}]}'))
messages = [dict(role='system', content='edit'), dict(role='user', content='warmer')]
payload = dict(base_url=settings['base_url'], model='dummy', messages=messages)
assert ai.coach(payload) == 'ok'
assert b'image_url' not in ai._open.call_args.args[0].data
messages[1]['content'] = [dict(type='text',text='warmer'),
                           dict(type='image_url', image_url=dict(url='data:image/jpeg;base64,AA=='))]
assert ai.coach(payload) == 'ok'
assert json.loads(ai._open.call_args.args[0].data)['messages'] == messages
for patch in [dict(base_url='https://other.invalid'),dict(model='other')]:
    try:
        ai.coach({**payload, **patch})
    except ValueError:
        continue
    raise AssertionError('unexpected destination')
settings['mode'] = 'rules'
try:
    ai.coach(payload)
except ValueError:
    pass
else:
    raise AssertionError('unexpected network request')
assert ai._open.call_count == 2
print('Coach transport OK')
