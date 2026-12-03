#!/usr/bin/env python3
"""Minimally patch samples/playground/serve.py so /site/ is served from <checkout>/site/.
Does not touch SDK or PixelLab code. Idempotent.
"""
import os, shutil, sys

def patch(serve_py):
    text = open(serve_py, encoding='utf-8').read()
    if "p == '/site' or p.startswith('/site/')" in text:
        print('already patched', serve_py)
        return False
    bak = serve_py + '.bak-site'
    if not os.path.exists(bak):
        shutil.copy2(serve_py, bak)
        print('backup', bak)

    old_here = "HERE = os.path.dirname(os.path.abspath(__file__))\nSDK = os.environ.get('FX_SDK_ROOT', './sdk')\n"
    new_here = (
        "HERE = os.path.dirname(os.path.abspath(__file__))\n"
        "SDK = os.environ.get('FX_SDK_ROOT', './sdk')\n"
        "ROOT = os.path.dirname(HERE)  # checkout root (…/fx-sdk-handoff or …/fx-demo3)\n"
        "SITE = os.path.join(ROOT, 'site')  # local docs/demo draft; not published\n"
    )
    if old_here not in text:
        sys.exit(f'anchor HERE/SDK not found in {serve_py}')
    text = text.replace(old_here, new_here, 1)

    old_trans = (
        "        if p.startswith('/prototype'):\n"
        "            return os.path.join(HERE, p[len('/prototype'):].lstrip('/'))\n"
        "        return os.path.join(SDK, p.lstrip('/'))\n"
    )
    new_trans = (
        "        if p.startswith('/prototype'):\n"
        "            return os.path.join(HERE, p[len('/prototype'):].lstrip('/'))\n"
        "        if p == '/site' or p.startswith('/site/'):\n"
        "            return os.path.join(SITE, p[len('/site'):].lstrip('/'))\n"
        "        return os.path.join(SDK, p.lstrip('/'))\n"
    )
    if old_trans not in text:
        sys.exit(f'anchor translate_path not found in {serve_py}')
    text = text.replace(old_trans, new_trans, 1)

    old_get = (
        "        if p in ('/', '/.'):\n"
        "            self.send_response(302); self.send_header('Location', '/samples/playground/'); self.end_headers(); return\n"
    )
    new_get = (
        "        if p in ('/', '/.'):\n"
        "            self.send_response(302); self.send_header('Location', '/samples/playground/'); self.end_headers(); return\n"
        "        if p == '/site':\n"
        "            self.send_response(302); self.send_header('Location', '/site/'); self.end_headers(); return\n"
    )
    # Do not redirect p=='/site': posixpath.normpath('/site/') == '/site' and that loops.
    # SimpleHTTPRequestHandler already adds the trailing slash for directories.

    # mention the site in the docstring
    old_doc = "- /samples/playground/...  -> this folder (the page, backgrounds incl. video, segmentation weights)\n- everything else -> the fx-sdk main checkout"
    new_doc = "- /samples/playground/...  -> this folder (the page, backgrounds incl. video, segmentation weights)\n- /site/...       -> <checkout>/site (local docs/demo draft; not published)\n- everything else -> the fx-sdk main checkout"
    if old_doc in text:
        text = text.replace(old_doc, new_doc, 1)

    open(serve_py, 'w', encoding='utf-8').write(text)
    print('patched', serve_py)
    return True

def patch_run_sh(run_sh):
    if not os.path.exists(run_sh):
        print('no run.sh at', run_sh)
        return False
    text = open(run_sh, encoding='utf-8').read()
    if 'docs draft' in text or '/site/' in text and 'echo' in text:
        # avoid double-patch: look for the exact new echo
        if 'PulseFX SDK docs draft' in text:
            print('run.sh already mentions the site', run_sh)
            return False
    old = 'echo "PulseFX SDK test page: http://localhost:$PORT/samples/playground/   (FX_SDK_ROOT=$FX_SDK_ROOT)"\n'
    new = (
        'echo "PulseFX SDK test page:  http://localhost:$PORT/samples/playground/   (FX_SDK_ROOT=$FX_SDK_ROOT)"\n'
        'echo "PulseFX SDK docs draft: http://localhost:$PORT/site/"\n'
    )
    if old not in text:
        sys.exit(f'anchor run.sh echo not found in {run_sh}')
    bak = run_sh + '.bak-site'
    if not os.path.exists(bak):
        shutil.copy2(run_sh, bak)
        print('backup', bak)
    open(run_sh, 'w', encoding='utf-8').write(text.replace(old, new, 1))
    print('patched', run_sh)
    return True

if __name__ == '__main__':
    for path in sys.argv[1:]:
        if path.endswith('run.sh'):
            patch_run_sh(path)
        else:
            patch(path)
