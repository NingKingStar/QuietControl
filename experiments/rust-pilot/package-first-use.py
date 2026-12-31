"""Build a self-contained acceptance kit for clean Windows machines."""
from hashlib import sha256
from pathlib import Path
import os
import re
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

here = Path(__file__).resolve().parent
root = here.parents[1]
product = "bin/QuietControl-Rust-win-x64-preview.4.zip"
target = root / "bin/QuietControl-FirstUse-win-x64-preview.4.zip"


def script_bytes(file, crlf=False):
    # Keep the bytes pinned for the kit, independent of checkout settings.
    text = file.read_text(encoding="utf-8")
    return (text.replace("\n", "\r\n") if crlf else text).encode("utf-8")


items = {path: script_bytes(root / path, crlf=path == "install.ps1") for path in (
    "install.ps1", "packaging/install-rust.ps1", "packaging/install-state.ps1")}
items[product] = (root / product).read_bytes()
pin = re.search(rb"(?m)^\$offlinePin='([A-F0-9]{64})'", items["packaging/install-rust.ps1"])
if not pin or sha256(items[product]).hexdigest().upper() != pin[1].decode("ascii"):
    raise ValueError("Unexpected offline candidate")
lab = root / "bin/rust-lab"
tools = lab / "toolchain/bin"
gnu = lab / "toolchain/lib/rustlib/x86_64-pc-windows-gnu/bin"
env = dict(os.environ, PATH=os.pathsep.join(map(str, [lab / "llvm-tools", tools, gnu, os.environ["PATH"]])))
with TemporaryDirectory(prefix="first-use-build-", dir=lab) as tmp:
    fixture = Path(tmp) / "Surface.exe"
    subprocess.run([tools / "rustc.exe", "--edition=2021", "--cfg", "first_use",
                    "-C", "opt-level=s", "-C", "panic=abort", "-C", "strip=symbols",
                    "-C", "linker-flavor=ld.lld", "-C", "linker=rust-lld.exe",
                    "-C", "link-arg=--no-insert-timestamp", "accept-surface.rs", "-o", fixture],
                   cwd=here, env=env, check=True)
    items["Surface.exe"] = fixture.read_bytes()
surface_pin = sha256(items["Surface.exe"]).hexdigest().upper().encode("ascii")
script = script_bytes(here / "check-first-use.ps1", crlf=True)
if script.count(b"IN_KIT_ONLY") != 1:
    raise ValueError("Missing fixture hash field")
items["Check.ps1"] = script.replace(b"IN_KIT_ONLY", surface_pin)
items["Check-Desktop.ps1"] = (here / "check-first-desktop.ps1").read_text(encoding="utf-8-sig").encode("utf-8-sig")
if not items["Check.ps1"].startswith(b"\xef\xbb\xbf"):
    raise ValueError("The Windows PowerShell script requires a UTF-8 BOM")
items["Run-Check.cmd"] = ("\r\n".join([
    "@echo off", "setlocal",
    r'"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0Check.ps1" -SaveReport',
    'set "result=%errorlevel%"',
    "if not %result%==0 echo Check failed. No pass report was saved.",
    "pause", "exit /b %result%", ""])).encode("ascii")
items["Run-Desktop-Test.cmd"] = items["Run-Check.cmd"].replace(b"-SaveReport", b"-SaveReport -DesktopTest")
items["README.txt"] = """QuietControl 预览版 4 首次安装检查包

先核对整个检查包的 SHA256。用普通权限完整解压到可信的可写本地短路径。
Windows 10 或 11 x64。不要以管理员身份启动。双击以下任意一项。
Run-Check.cmd 仅检查临时安装、服务握手和离线复用。
Run-Desktop-Test.cmd 额外启动包内 Rust 测试窗口，限临时用户目录中的专用样例。
它只为本次样例写入测试授权，核对私有桌面、客户区图像与进程标记，
在该样例内点击一次并验证回执，关闭后检查进程退出。不会授权实际用户目录。
命令窗口显示结果，成功后本目录生成 first-use-*.json。只需保留这份结果。
没有通过报告时，记录失败步骤。不要发送包含个人路径、账户或凭据的原始日志。

程序仅在新的临时目录中测试真实安装脚本、独立服务自检、两份 Skill 及离线缓存重装。
不会注册服务、修改当前客户端、安装运行时、启动网页或申请 UAC。缺少 WebView2 时
webConfigured 为 false，表示只生成了桌面配置。成功后自动清理临时目录。
这份结果只证明所选临时测试。真实新账户、客户端调用、前台无干扰和网页操作
需要单独验收。bin 内为被测原始 ZIP。测试后可删除解压出的检查包。
""".replace("\n", "\r\n").encode("utf-8-sig")
with ZipFile(target.with_suffix(".tmp"), "w") as archive:
    for name, data in sorted(items.items()):
        archive.writestr(ZipInfo(name, (2026, 12, 29, 0, 0, 0)), data, compress_type=ZIP_DEFLATED)
target.with_suffix(".tmp").replace(target)
print(target.name, sha256(target.read_bytes()).hexdigest().upper())
