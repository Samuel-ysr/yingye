from pathlib import Path

root = Path(__file__).resolve().parent / 'ios/Yingye/www'
engine = (root / 'engine.js').read_text('utf8').replace('export function ', 'function ')
exporter = (root / 'gpu.js').read_text('utf8') + (root / 'export.js').read_text('utf8')
app = (root / 'app.js').read_text('utf8')
assert app.startswith('import ') and "from './engine.js'" in app.splitlines()[0]
coach = (Path(__file__).resolve().parent / 'coach.js').read_text('utf8')
studio = (Path(__file__).resolve().parent / 'studio.js').read_text('utf8')
bundle = '(function(){\n"use strict";\n' + engine + coach + studio + exporter + app[app.index('\n'):] + '\n})();\n'
(root / 'bundle.js').write_text(bundle, encoding='utf8', newline='\n')
