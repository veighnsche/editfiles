import sys
from pathlib import Path

path = Path(sys.argv[1])
source = path.read_text()
source = source.replace(
    "module_or_path = new URL('core_pdf_bg.wasm', import.meta.url);",
    'module_or_path = "/desk-assets/pdf-core/core_pdf_bg.wasm";',
)
path.write_text(source)
