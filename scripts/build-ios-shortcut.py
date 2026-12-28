#!/usr/bin/env python3
"""Generate and optionally sign iPhone Shortcuts (.shortcut) for EvoBioRadar /clips quick save.

Modes:
  - all (default): builds both `EvoBioRadar速存.shortcut` and `EvoBioRadar剪贴板自动存.shortcut` in `deploy/`.
  - quick: Share Sheet + Clipboard fallback shortcut.
  - clipboard: Auto-detect `mp.weixin.qq.com/s` in clipboard (for iOS Automation when leaving WeChat or Back Tap).

Uses only the Python standard library and macOS's built-in `/usr/bin/shortcuts sign` command.
"""
from __future__ import annotations

import argparse
import pathlib
import plistlib
import shutil
import subprocess
import sys
import tempfile
import uuid

DEFAULT_URL = "http://YOUR_SERVER_IP:3000/api/site/evobio/clips/quick"
QUICK_NAME = "EvoBioRadar速存"
CLIPBOARD_NAME = "EvoBioRadar剪贴板自动存"
DEPLOY_DIR = pathlib.Path(__file__).resolve().parent.parent / "deploy"
OBJECT_REPLACEMENT = "\ufffc"


def token_string(attachment: dict) -> dict:
    return {
        "Value": {
            "string": OBJECT_REPLACEMENT,
            "attachmentsByRange": {
                "{0, 1}": attachment,
            },
        },
        "WFSerializationType": "WFTextTokenString",
    }


def make_kv_field(key: str, value: dict | str) -> dict:
    return {
        "WFItemType": 0,
        "WFKey": {
            "Value": {"string": key},
            "WFSerializationType": "WFTextTokenString",
        },
        "WFValue": value
        if isinstance(value, dict)
        else {
            "Value": {"string": value},
            "WFSerializationType": "WFTextTokenString",
        },
    }


def make_download_action(url: str, input_attachment: dict, token: str | None, req_uuid: str) -> dict:
    download_params: dict = {
        "UUID": req_uuid,
        "CustomOutputName": "响应结果",
        "WFURL": url,
        "WFHTTPMethod": "POST",
        "WFHTTPBodyType": "Json",
        "WFJSONValues": {
            "Value": {
                "WFDictionaryFieldValueItems": [
                    make_kv_field("text", token_string(input_attachment)),
                ],
            },
            "WFSerializationType": "WFDictionaryFieldValue",
        },
    }
    if token:
        download_params["ShowHeaders"] = True
        download_params["WFHTTPHeaders"] = {
            "Value": {
                "WFDictionaryFieldValueItems": [
                    make_kv_field("Authorization", f"Bearer {token}"),
                ],
            },
            "WFSerializationType": "WFDictionaryFieldValue",
        }
    return {
        "WFWorkflowActionIdentifier": "is.workflow.actions.downloadurl",
        "WFWorkflowActionParameters": download_params,
    }


def base_shortcut_shell(actions: list[dict], *, share_sheet: bool) -> dict:
    return {
        "WFWorkflowMinimumClientVersion": 900,
        "WFWorkflowMinimumClientVersionString": "900",
        "WFWorkflowClientVersion": "2612.0.4",
        "WFWorkflowIcon": {
            "WFWorkflowIconStartColor": 431817727,
            "WFWorkflowIconGlyphNumber": 59771,
        },
        "WFWorkflowTypes": ["ActionExtension"] if share_sheet else [],
        "WFWorkflowImportQuestions": [],
        "WFWorkflowInputContentItemClasses": [
            "WFURLContentItem",
            "WFStringContentItem",
            "WFRichTextContentItem",
        ],
        "WFWorkflowOutputContentItemClasses": [],
        "WFWorkflowHasOutputFallback": False,
        "WFWorkflowHasShortcutInputVariables": share_sheet,
        "WFWorkflowNoInputBehavior": {
            "Name": "WFWorkflowNoInputBehaviorGetClipboard",
            "Parameters": {},
        },
        "WFWorkflowActions": actions,
    }


def build_quick_shortcut(url: str, token: str | None = None) -> dict:
    req_uuid = str(uuid.uuid4()).upper()
    dict_uuid = str(uuid.uuid4()).upper()
    title_uuid = str(uuid.uuid4()).upper()

    actions = [
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.comment",
            "WFWorkflowActionParameters": {
                "WFCommentActionText": (
                    "Tailscale 方案 A：在下方「获取 URL 内容」之前插入「设置 VPN → 连接 Tailscale」+「等待 2 秒」，"
                    "在末尾插入「设置 VPN → 断开连接 Tailscale」。无共享输入时自动读取剪贴板。"
                ),
            },
        },
        make_download_action(url, {"Type": "ExtensionInput"}, token, req_uuid),
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.detect.dictionary",
            "WFWorkflowActionParameters": {
                "UUID": dict_uuid,
                "WFInput": {
                    "Value": {
                        "OutputName": "响应结果",
                        "OutputUUID": req_uuid,
                        "Type": "ActionOutput",
                    },
                    "WFSerializationType": "WFTextTokenAttachment",
                },
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.getvalueforkey",
            "WFWorkflowActionParameters": {
                "UUID": title_uuid,
                "WFDictionaryKey": "title",
                "WFInput": {
                    "Value": {
                        "OutputName": "Dictionary",
                        "OutputUUID": dict_uuid,
                        "Type": "ActionOutput",
                    },
                    "WFSerializationType": "WFTextTokenAttachment",
                },
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.notification",
            "WFWorkflowActionParameters": {
                "WFNotificationActionTitle": "已保存到 EvoBioRadar",
                "WFNotificationActionBody": {
                    "Value": {
                        "string": f"《{OBJECT_REPLACEMENT}》已存入本地剪藏箱",
                        "attachmentsByRange": {
                            "{1, 1}": {
                                "OutputName": "Dictionary Value",
                                "OutputUUID": title_uuid,
                                "Type": "ActionOutput",
                            },
                        },
                    },
                    "WFSerializationType": "WFTextTokenString",
                },
            },
        },
    ]
    return base_shortcut_shell(actions, share_sheet=True)


def build_clipboard_shortcut(url: str, token: str | None = None) -> dict:
    clip_uuid = str(uuid.uuid4()).upper()
    outer_if_uuid = str(uuid.uuid4()).upper()
    req_uuid = str(uuid.uuid4()).upper()
    dict_uuid = str(uuid.uuid4()).upper()
    flag_uuid = str(uuid.uuid4()).upper()
    inner_if_uuid = str(uuid.uuid4()).upper()
    title_uuid = str(uuid.uuid4()).upper()

    actions = [
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.getclipboard",
            "WFWorkflowActionParameters": {
                "UUID": clip_uuid,
                "CustomOutputName": "剪贴板",
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.comment",
            "WFWorkflowActionParameters": {
                "WFCommentActionText": (
                    "配合「自动化 → App 微信已关闭 → 立即运行」使用。"
                    "请把「设置 VPN → 连接 Tailscale」+「等待 2 秒」拖入下方外层「如果」内、POST 之前，"
                    "把「断开连接 Tailscale」拖到 POST 之后，这样只有复制了公众号链接才会唤醒 VPN。"
                ),
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.conditional",
            "WFWorkflowActionParameters": {
                "GroupingIdentifier": outer_if_uuid,
                "WFControlFlowMode": 0,
                "WFCondition": 99,  # contains
                "WFConditionalActionString": "mp.weixin.qq.com/s",
                "WFInput": {
                    "Type": "Variable",
                    "Variable": {
                        "Value": {
                            "OutputName": "剪贴板",
                            "OutputUUID": clip_uuid,
                            "Type": "ActionOutput",
                        },
                        "WFSerializationType": "WFTextTokenAttachment",
                    },
                },
            },
        },
        make_download_action(
            url,
            {
                "OutputName": "剪贴板",
                "OutputUUID": clip_uuid,
                "Type": "ActionOutput",
            },
            token,
            req_uuid,
        ),
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.detect.dictionary",
            "WFWorkflowActionParameters": {
                "UUID": dict_uuid,
                "WFInput": {
                    "Value": {
                        "OutputName": "响应结果",
                        "OutputUUID": req_uuid,
                        "Type": "ActionOutput",
                    },
                    "WFSerializationType": "WFTextTokenAttachment",
                },
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.getvalueforkey",
            "WFWorkflowActionParameters": {
                "UUID": flag_uuid,
                "WFDictionaryKey": "createdFlag",
                "WFInput": {
                    "Value": {
                        "OutputName": "Dictionary",
                        "OutputUUID": dict_uuid,
                        "Type": "ActionOutput",
                    },
                    "WFSerializationType": "WFTextTokenAttachment",
                },
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.conditional",
            "WFWorkflowActionParameters": {
                "GroupingIdentifier": inner_if_uuid,
                "WFControlFlowMode": 0,
                "WFCondition": 4,  # equals
                "WFConditionalActionString": "NEW",
                "WFInput": {
                    "Type": "Variable",
                    "Variable": {
                        "Value": {
                            "OutputName": "Dictionary Value",
                            "OutputUUID": flag_uuid,
                            "Type": "ActionOutput",
                        },
                        "WFSerializationType": "WFTextTokenAttachment",
                    },
                },
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.getvalueforkey",
            "WFWorkflowActionParameters": {
                "UUID": title_uuid,
                "WFDictionaryKey": "title",
                "WFInput": {
                    "Value": {
                        "OutputName": "Dictionary",
                        "OutputUUID": dict_uuid,
                        "Type": "ActionOutput",
                    },
                    "WFSerializationType": "WFTextTokenAttachment",
                },
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.notification",
            "WFWorkflowActionParameters": {
                "WFNotificationActionTitle": "已自动保存微信文章",
                "WFNotificationActionBody": {
                    "Value": {
                        "string": f"《{OBJECT_REPLACEMENT}》已存入本地剪藏箱",
                        "attachmentsByRange": {
                            "{1, 1}": {
                                "OutputName": "Dictionary Value",
                                "OutputUUID": title_uuid,
                                "Type": "ActionOutput",
                            },
                        },
                    },
                    "WFSerializationType": "WFTextTokenString",
                },
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.conditional",
            "WFWorkflowActionParameters": {
                "GroupingIdentifier": inner_if_uuid,
                "WFControlFlowMode": 2,
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.conditional",
            "WFWorkflowActionParameters": {
                "GroupingIdentifier": outer_if_uuid,
                "WFControlFlowMode": 2,
            },
        },
    ]
    return base_shortcut_shell(actions, share_sheet=False)


def write_one(plist_data: dict, name: str, out_path: pathlib.Path, *, no_sign: bool) -> int:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    if no_sign:
        with out_path.open("wb") as fp:
            plistlib.dump(plist_data, fp, fmt=plistlib.FMT_BINARY)
        print(f"Wrote unsigned shortcut plist: {out_path} ({out_path.stat().st_size} bytes)")
        return 0

    shortcuts_bin = shutil.which("shortcuts") or "/usr/bin/shortcuts"
    if not pathlib.Path(shortcuts_bin).exists():
        print("Error: macOS /usr/bin/shortcuts not found. Re-run with --no-sign or sign on a Mac.", file=sys.stderr)
        return 1

    with tempfile.TemporaryDirectory(prefix="evobio-shortcut-") as tmpdir:
        unsigned_path = pathlib.Path(tmpdir) / f"{name}.shortcut"
        with unsigned_path.open("wb") as fp:
            plistlib.dump(plist_data, fp, fmt=plistlib.FMT_BINARY)
        cmd = [
            shortcuts_bin,
            "sign",
            "--mode",
            "anyone",
            "--input",
            str(unsigned_path),
            "--output",
            str(out_path),
        ]
        result = subprocess.run(cmd, capture_output=True, text=True)
        if result.returncode != 0:
            err = (result.stderr or result.stdout or "").strip()
            print(f"Error signing {name} ({result.returncode}): {err}", file=sys.stderr)
            return result.returncode

    print(f"Signed shortcut created: {out_path} ({out_path.stat().st_size} bytes)")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Build and sign iPhone Shortcuts for EvoBioRadar /clips quick save.")
    parser.add_argument("--mode", choices=["all", "quick", "clipboard"], default="all", help="Shortcut variant to build (default: all)")
    parser.add_argument("--url", default=DEFAULT_URL, help=f"Quick-save POST endpoint (default: {DEFAULT_URL})")
    parser.add_argument("--token", default=None, help="Optional EVOBIO_CLIP_TOKEN for Authorization: Bearer <token>")
    parser.add_argument("--name", default=None, help="Optional name override (used only for single-mode builds)")
    parser.add_argument("--output", default=None, help="Optional output path (used only for single-mode builds)")
    parser.add_argument("--no-sign", action="store_true", help="Write unsigned binary plist without calling /usr/bin/shortcuts sign")
    args = parser.parse_args()

    url = args.url.strip()
    token = args.token.strip() if args.token else None

    if args.mode == "all":
        rc1 = write_one(build_quick_shortcut(url, token), QUICK_NAME, DEPLOY_DIR / f"{QUICK_NAME}.shortcut", no_sign=args.no_sign)
        if rc1 != 0:
            return rc1
        return write_one(build_clipboard_shortcut(url, token), CLIPBOARD_NAME, DEPLOY_DIR / f"{CLIPBOARD_NAME}.shortcut", no_sign=args.no_sign)

    if args.mode == "quick":
        name = args.name or QUICK_NAME
        out = pathlib.Path(args.output).expanduser().resolve() if args.output else (DEPLOY_DIR / f"{name}.shortcut")
        return write_one(build_quick_shortcut(url, token), name, out, no_sign=args.no_sign)

    name = args.name or CLIPBOARD_NAME
    out = pathlib.Path(args.output).expanduser().resolve() if args.output else (DEPLOY_DIR / f"{name}.shortcut")
    return write_one(build_clipboard_shortcut(url, token), name, out, no_sign=args.no_sign)


if __name__ == "__main__":
    raise SystemExit(main())
