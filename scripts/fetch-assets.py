#!/usr/bin/env python3
"""Download FETCH.json assets and verify size + sha256.

Entries with a "member" field are extracted from the downloaded archive.
The sha256 is of the extracted member, not the archive. The archive is
downloaded once when several entries share the same URL.
Already-present files that match size and sha256 are skipped.

An entry with "derive": "tf2onnx-1.17.0-opset17" is not a straight download.
Its url is the upstream file named in the entry. scripts/derive_assets.py
converts that file, and the sha256 and size are of the ONNX written to path.
"""
import hashlib
import json
import os
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

DERIVE_TF2ONNX = "tf2onnx-1.17.0-opset17"


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def curl_to(url: str, dest: Path, ua: str):
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(dest.name + ".part")
    tmp.unlink(missing_ok=True)
    cmd = [
        "curl", "-L", "--fail", "--retry", "3", "--retry-delay", "2",
        "--max-time", "300", "-A", ua, "-o", str(tmp), url,
    ]
    p = subprocess.run(cmd)
    if p.returncode != 0:
        tmp.unlink(missing_ok=True)
        return None
    return tmp


def derive_python(root: Path):
    """Return (python, env) that can import tf2onnx, tensorflow, and onnx."""
    env = os.environ.copy()
    probe = [sys.executable, "-c", "import tf2onnx, tensorflow, onnx"]
    quiet = {"stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL}
    if subprocess.run(probe, env=env, **quiet).returncode == 0:
        return sys.executable, env
    target = Path(os.environ.get("FX_DERIVE_PY", "/tmp/fx-derived-py"))
    env["PYTHONPATH"] = str(target) + os.pathsep + env.get("PYTHONPATH", "")
    if subprocess.run(probe, env=env, **quiet).returncode == 0:
        return sys.executable, env
    requirements = root / "scripts" / "requirements-derived.txt"
    print(f"  installing {requirements} into {target}", flush=True)
    installed = subprocess.run(
        [sys.executable, "-m", "pip", "install", "--target", str(target), "-r", str(requirements)],
    )
    if installed.returncode != 0:
        raise RuntimeError(f"could not install {requirements}")
    if subprocess.run(probe, env=env).returncode != 0:
        raise RuntimeError("tf2onnx is not importable after install")
    return sys.executable, env


def run_derive(root: Path, name: str):
    python, env = derive_python(root)
    script = root / "scripts" / "derive_assets.py"
    result = subprocess.run([python, str(script), "--only", name], env=env)
    if result.returncode != 0:
        raise RuntimeError(f"derive failed for {name}")


def main() -> int:
    if len(sys.argv) < 3:
        print("usage: fetch-assets.py MANIFEST.json ROOT", file=sys.stderr)
        return 2
    manifest = Path(sys.argv[1])
    root = Path(sys.argv[2])
    ua = sys.argv[3] if len(sys.argv) > 3 else "Mozilla/5.0 (compatible; fx-sdk-playground-fetch/1.0)"
    items = json.loads(manifest.read_text())
    failed = 0
    ok = 0
    skipped = 0
    archive_cache = {}

    def cached_archive(url: str):
        cached = archive_cache.get(url)
        if cached is not None and cached.exists():
            return cached
        tmpdir = Path(tempfile.mkdtemp(prefix="fx-fetch-arc-"))
        raw = curl_to(url, tmpdir / "archive.bin", ua)
        if raw is None:
            return None
        archive_cache[url] = raw
        return raw

    for i, item in enumerate(items, 1):
        rel = item["path"]
        url = item["url"]
        exp_hash = item["sha256"].lower()
        exp_size = int(item["size"])
        member = item.get("member")
        dest = root / rel
        print(f"[{i}/{len(items)}] {rel}", flush=True)
        if dest.exists() and dest.stat().st_size == exp_size and sha256_file(dest).lower() == exp_hash:
            print("  skip  already present and hash matches", flush=True)
            skipped += 1
            ok += 1
            continue
        derive = item.get("derive")
        if derive:
            if derive != DERIVE_TF2ONNX:
                print(f"error: unknown derive {derive} for {rel}", file=sys.stderr)
                failed += 1
                continue
            print(f"  derive {derive} from {url}", flush=True)
            try:
                run_derive(root, Path(rel).name)
            except RuntimeError as e:
                print(f"error: {e}", file=sys.stderr)
                failed += 1
                continue
            if not dest.exists():
                print(f"error: derive did not write {rel}", file=sys.stderr)
                failed += 1
                continue
            size = dest.stat().st_size
            got = sha256_file(dest)
            if size != exp_size or got.lower() != exp_hash:
                print(f"error: derived {rel} does not match FETCH.json", file=sys.stderr)
                print(f"  size {size} sha256 {got}", file=sys.stderr)
                print(f"  expected size {exp_size} sha256 {exp_hash}", file=sys.stderr)
                failed += 1
                continue
            print(f"  ok  {size} bytes  {got}", flush=True)
            ok += 1
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = None
        if member:
            print(f"  GET {url}  (member {member})", flush=True)
            arc = cached_archive(url)
            if arc is None:
                print(f"error: download failed for archive {url}", file=sys.stderr)
                failed += 1
                continue
            try:
                with tarfile.open(arc) as tf:
                    try:
                        info = tf.getmember(member)
                    except KeyError:
                        print(f"error: member {member} not in archive for {rel}", file=sys.stderr)
                        failed += 1
                        continue
                    src = tf.extractfile(info)
                    if src is None:
                        print(f"error: could not extract {member} for {rel}", file=sys.stderr)
                        failed += 1
                        continue
                    tmp = dest.with_name(dest.name + ".part")
                    with open(tmp, "wb") as out:
                        while True:
                            chunk = src.read(1 << 20)
                            if not chunk:
                                break
                            out.write(chunk)
            except tarfile.TarError as e:
                print(f"error: archive error for {rel}: {e}", file=sys.stderr)
                failed += 1
                continue
        else:
            print(f"  GET {url}", flush=True)
            tmp = curl_to(url, dest, ua)
            if tmp is None:
                print(f"error: download failed for {rel}", file=sys.stderr)
                failed += 1
                continue
        size = tmp.stat().st_size
        if size != exp_size:
            print(f"error: size mismatch for {rel}: got {size}, expected {exp_size}", file=sys.stderr)
            tmp.unlink(missing_ok=True)
            failed += 1
            continue
        got = sha256_file(tmp)
        if got.lower() != exp_hash:
            print(f"error: sha256 mismatch for {rel}:", file=sys.stderr)
            print(f"  got      {got}", file=sys.stderr)
            print(f"  expected {exp_hash}", file=sys.stderr)
            tmp.unlink(missing_ok=True)
            failed += 1
            continue
        tmp.replace(dest)
        print(f"  ok  {size} bytes  {got}", flush=True)
        ok += 1

    print(f"fetched {ok}/{len(items)} files ({skipped} already present)", flush=True)
    if failed:
        print(f"error: {failed} file(s) failed size or sha256 checks", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
