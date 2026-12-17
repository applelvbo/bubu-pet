#!/usr/bin/env python3
"""把最新的 mac 安装包以固定名同步到 Gitee 仓库 Releases/ 目录（覆盖）。

跟移动端的 bubu-pet.apk 是同一个思路：文件名不带版本号，永远指向最新版，
对外链接固定不变，发新版只要覆盖它。

文件名按架构区分：
    arm64（M 系列）→ Releases/bubu-pet-mac-arm64.dmg（传 ...-Mac-arm64.dmg）
    x86（Intel，内部架构 x64）→ Releases/bubu-pet-mac-x86.dmg（传 ...-Mac-x86.dmg，旧名 -x64 也认）

用法：
    python3 tools/sync-mac-repo.py [dmg路径]
    不传路径时自动取 release/ 下最新的 .dmg

环境变量：
    GITEE_TOKEN / GITEE_REPO   优先于 mobile/.gitee-token、mobile/.gitee-repo
    SYNC_SKIP=1                跳过（打包脚本里用）
"""
import base64
import glob
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
API = "https://gitee.com/api/v5"
TARGET_NAME = "Releases/bubu-pet-mac-arm64.dmg"
X86_NAME = "Releases/bubu-pet-mac-x86.dmg"
LEGACY_NAME = "bubu-pet-mac.dmg"   # 根目录兼容旧链接（内容同 arm64 主包）


def fold_token(path):
    if not os.path.exists(path):
        return ""
    return open(path, encoding="utf-8").read().strip()


def pick_token():
    t = os.environ.get("GITEE_TOKEN", "").strip()
    if t:
        return t
    return fold_token(os.path.join(ROOT, "mobile", ".gitee-token"))


def pick_repo():
    r = os.environ.get("GITEE_REPO", "").strip()
    if r:
        return r
    return fold_token(os.path.join(ROOT, "mobile", ".gitee-repo"))


def pick_dmg(arg):
    if arg:
        return arg
    cands = sorted(
        glob.glob(os.path.join(ROOT, "release", "*.dmg")),
        key=os.path.getmtime,
        reverse=True,
    )
    return cands[0] if cands else ""


def api_call(url, params, method):
    data = urllib.parse.urlencode(params).encode()
    req = urllib.request.Request(url, data=data, method=method)
    try:
        with urllib.request.urlopen(req, timeout=900) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")[:300]
        return {"error": e.code, "body": body}
    except Exception as e:  # noqa: BLE001
        return {"error": str(e)}


def main():
    if os.environ.get("SYNC_SKIP") == "1":
        print("已跳过 Gitee 同步（SYNC_SKIP=1）")
        return 0

    token = pick_token()
    if not token:
        print("跳过：没有 Gitee 令牌（mobile/.gitee-token 或 GITEE_TOKEN）")
        return 0
    repo = pick_repo()
    if not repo:
        print("跳过：没有 Gitee 仓库名（mobile/.gitee-repo 或 GITEE_REPO）")
        return 0

    dmg = pick_dmg(sys.argv[1] if len(sys.argv) > 1 else "")
    if not dmg or not os.path.isfile(dmg):
        print("跳过：找不到 dmg 包")
        return 0

    # 架构不同目标文件不同，别把 x64 包盖到 arm64 的固定名上
    base = os.path.basename(dmg)
    is_x86 = ("-x86" in base or "-x64" in base)
    targets = [X86_NAME if is_x86 else TARGET_NAME]
    # 兼容老路径：根目录的 bubu-pet-mac.dmg 曾是对外固定链，已迁到 Releases/，
    # 根目录再留一份同内容副本，免得旧链接 404。x86 以前没在根目录放过，不用留。
    if not is_x86:
        targets.append(LEGACY_NAME)
    size_mb = os.path.getsize(dmg) / 1048576.0
    b64 = None

    for target_name in targets:
        print("同步到 Gitee：%s → %s（%.1f MB）" % (base, target_name, size_mb))
        url = "%s/repos/%s/contents/%s" % (API, repo, target_name)
        if b64 is None:
            b64 = base64.b64encode(open(dmg, "rb").read()).decode()

        got = api_call(url + "?" + urllib.parse.urlencode({"access_token": token}), {}, "GET")
        if "error" in got and got.get("error") not in (404,):
            print("取现有文件失败：%s" % got)
            return 1
        sha = got.get("sha", "") if isinstance(got, dict) else ""

        params = {
            "access_token": token,
            "content": b64,
            "message": "sync: latest macOS dmg (%s)" % target_name,
        }
        if sha:
            params["sha"] = sha
        res = api_call(url, params, "PUT" if sha else "POST")
        if isinstance(res, dict) and ("content" in res or "sha" in res):
            print("  完成：https://gitee.com/%s/raw/master/%s" % (repo, target_name))
            continue
        print("上传失败（%s）：%s" % (target_name, res))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
