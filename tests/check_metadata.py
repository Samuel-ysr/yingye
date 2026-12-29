from pathlib import Path
from io import BytesIO
from PIL import Image

source = (Path(__file__).resolve().parents[1] / 'app.py').read_text('utf8')
META = {}
exec(source[source.index('def _remember_meta'):source.index('PAGE = r')])
buf = BytesIO()
Image.new('RGB', (20, 20), 'red').save(buf, 'JPEG')
jpg = buf.getvalue()
tags = Image.Exif()
tags[272] = 'Camera'
tags[274] = 6
tags[34665] = {36867: '2026:12:01 10:00:00'}
tags[34853] = {1: 'N', 2: (31.0, 12.0, 0.0)}
icc = b'x' * 80000
buf = BytesIO()
Image.new('RGB', (20, 20)).save(buf, 'JPEG', exif=tags, icc_profile=icc)
_remember_meta('test', buf.getvalue())
for keep in (False, True):
    result = _attach_metadata(jpg, 'test', True) if keep else _attach_metadata(jpg, 'test')
    im = Image.open(BytesIO(result))
    exif = im.getexif()
    assert exif[272] == 'Camera' and 274 not in exif
    assert exif.get_ifd(34665)[36867] == '2026:12:01 10:00:00'
    assert (34853 in exif) == keep
    assert im.info['icc_profile'] == icc
    assert result.endswith(jpg[2:])
META['bad'] = {'exif': b'broken'}
assert _attach_metadata(jpg, 'bad') == jpg
print('JPEG metadata OK')
