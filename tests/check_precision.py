import json
from pathlib import Path
import subprocess
import tempfile
import sys

import numpy as np
import cv2
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app
from grading import grade
from luts import BUILTIN

handler = object.__new__(app.Handler)
ramp = np.arange(65536, dtype=np.uint16).reshape(256, 256)
im = np.repeat(ramp[...,None], 3, axis=2)
for ext in ('.png','.tiff'):
    ok, buf = cv2.imencode(ext, im)
    assert ok
    raw = app.load_image(buf.tobytes(), 'test'+ext)
    assert np.array_equal(im, raw)
    out = handler._render(raw, {}, 4096, depth=16)[0]
    assert np.array_equal(im, out),np.max(np.abs(im.astype(int)-out))
for payload in [
    {'params':{'exposure':.12,'temp':6,'saturation':8,'denoise':20,'sharpness':24}},
    {'curves':{'rgb':[[0,0],[.5,.61],[1,1]]}},
    {'lut':next(iter(BUILTIN)),'lutStrength':.4},
    {'masks':[dict(type='linear',geo={},params={'temp':14})]},
]:
    out = handler._render(im, payload, 4096, depth=16)[0]
    assert np.unique(out[...,1]).size>30000
print('Desktop ramp: 65536 levels, filters preserve >30000')
rng = np.random.default_rng(42)
rgb = rng.integers(0, 65536, (473, 320, 3), dtype=np.uint16)
params = dict(temp=18, tint=5, saturation=15, vibrance=20, exposure=-.2)
complex_params = dict(params,chromaNR=73,edgeBoost=44,lensLight=68,fadeFilm=19,contrast=20, shadows=15,sharpness=30,clarity=25,
                      vignette=19,grain=15,dehaze=8,denoise=30,split_teal=5,blue_sat=12)
whole, strips = [handler._render(rgb, dict(params=complex_params), 4096,
                                depth=16, strip_pixels=limit)[0] for limit in (200000, 19200)]
err=np.max(np.abs(whole.astype(int)-strips))
assert err<=2,err
print('Desktop strip max error',err)
with tempfile.TemporaryDirectory() as temp:
    folder=Path(temp)
    rgb.tofile(folder/'data.bin')
    subprocess.run(['node',str(Path(__file__).with_suffix('.cjs')),temp,json.dumps(params)], check=True)
    output = cv2.imread(str(folder/'test.png'),cv2.IMREAD_UNCHANGED)
    assert output.dtype==np.uint16 and np.array_equal(output[...,0],ramp)
    detail = dict(chromaNR=73,edgeBoost=44,lensLight=68,fadeFilm=19)
    expected = handler._render(rgb[...,::-1].copy(), dict(params=detail), 4096, depth=16)[0]
    actual = cv2.imread(str(folder/'detail.png'),cv2.IMREAD_UNCHANGED)
    error = np.abs(expected.astype(int)-actual[...,:3])
    print('Detail error in 16-bit units: mean %.3f, max %d'%(error.mean(),error.max()))
    assert error.mean()<1 and error.max()<10
    mobile = cv2.imread(str(folder/'mobile.png'),cv2.IMREAD_UNCHANGED)
    desktop=grade(rgb[...,::-1].copy(), params)
    diff=np.abs(desktop.astype(int)-mobile[...,:3])
    print('Color error in 16-bit units: mean %.3f, max %d'%(diff.mean(),diff.max()))
    assert diff.mean()<1 and diff.max()<10
