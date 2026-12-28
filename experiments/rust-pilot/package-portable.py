"""Run with Python 3.11+ in the prepared Windows x64 Rust build environment."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tomllib
from zipfile import ZipFile, ZIP_DEFLATED

root = Path(__file__).resolve().parent
lab = root.parents[1] / "bin/rust-lab"
dist = lab / "dist-build"
capture = lab / "capture-target"
registry = lab / "cargo-home/registry/src"
env = dict(os.environ, CARGO_HOME=str(lab / "cargo-home"))
env["PATH"] = os.pathsep.join(map(str, [lab/"llvm-tools", lab/"toolchain/bin",
    lab/"toolchain/lib/rustlib/x86_64-pc-windows-gnu/bin", env["PATH"]]))


def build(target, *args):
    subprocess.run(["cargo", *args], cwd=root, check=True,
                   env=dict(env, CARGO_TARGET_DIR=str(target)))


def digest(data):
    return hashlib.sha256(data).hexdigest().upper()


def pinned(path, sha):
    data = path.read_bytes()
    if digest(data) != sha:
        raise ValueError(f"Unexpected file: {path}")
    return data


build(dist, "build", "--release", "--locked", "--offline", "--features", "portable",
      "--bin", "quiet-web", "--bin", "quiet-rust")
build(capture, "rustc", "--release", "--offline", "--locked", "--manifest-path",
      "station-capture/Cargo.toml", "--bin", "quiet-view", "--", "-C",
      "linker-flavor=ld.lld", "-C", "linker=rust-lld.exe")
installer = "MicrosoftEdgeWebview2Setup.exe"
sdk = dist/"wv.nupkg"
pinned(sdk, "CE932A5FC2E49A050839434EEC3D31F8FF0B7CB8E2FFCC79CB541B256F4B1F2B")
files = {
    "quiet-rust.exe": (dist/"release/quiet-rust.exe").read_bytes(),
    "quiet-web.exe": (dist/"release/quiet-web.exe").read_bytes(),
    "quiet-view.exe": (capture/"release/quiet-view.exe").read_bytes(),
    installer: pinned(dist/installer, "63E5BF691A7EF836950A28AB98DCA63A0572BDADABE15A69588E61CF7F1812A1"),
}
with ZipFile(sdk) as z:
    files["WebView2Loader.dll"] = z.read("runtimes/win-x64/native/WebView2Loader.dll")
    for name in ["LICENSE.txt", "NOTICE.txt"]:
        files["licenses/WebView2/"+name] = z.read(name)
aliases = {"quiet-rust.exe": "quiet-desktop", "quiet-web.exe": "quiet-web"}
hashes = {aliases.get(n, n): digest(data) for n, data in files.items() if n.endswith((".exe", ".dll"))}
files["checksums.json"] = json.dumps(hashes, indent=2).encode()
files["Setup.cmd"] = (root.parents[1]/"packaging/portable/Setup.cmd").read_bytes()
for skill in ("quiet-desktop", "quiet-web"):
    name = f"skills/{skill}/SKILL.md"
    files[name] = (root/"portable"/name).read_bytes()
for name in ["Setup.ps1", "README.md"]:
    files[name] = (root/"portable"/name).read_bytes()
for lock in (root/"Cargo.lock", root/"station-capture/Cargo.lock"):
    for crate in tomllib.loads(lock.read_text("utf8"))["package"]:
        if "source" not in crate:
            continue
        key = crate["name"] + "-" + crate["version"]
        src = next(registry.glob("*/"+key))
        notices = [p for p in src.iterdir() if p.is_file() and
                   p.name.upper().startswith(("LICENSE", "COPYING", "NOTICE"))]
        if not notices and key.startswith("webview2-com"):
            files[f"licenses/{key}/LICENSE"] = pinned(dist/"webview2-rs.LICENSE",
                "0DCF41516E608BBCB6CDC5229FEB7B86FE4A643B85E7DF251133C93408FDAC73")
        elif not notices:
            raise ValueError("Check license: " + key)
        for p in notices:
            files[f"licenses/{key}/{p.name}"] = p.read_bytes()
output = lab.parent / "QuietControl-Rust-win-x64-preview.zip"
with ZipFile(output.with_suffix(".tmp"), "w", compression=ZIP_DEFLATED) as archive:
    for name in sorted(files):
        archive.writestr(name, files[name])
output.with_suffix(".tmp").replace(output)
print(output, digest(output.read_bytes()))
