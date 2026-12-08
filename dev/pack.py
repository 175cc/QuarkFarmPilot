import importlib.util
import struct
from pathlib import Path
import zipfile


BASE_DIR = Path(__file__).resolve().parent
_ICON_RESOURCES_PATH = BASE_DIR / "icon_resources.py"
_ICON_SPEC = importlib.util.spec_from_file_location("qfp_icon_resources", _ICON_RESOURCES_PATH)
if _ICON_SPEC is None or _ICON_SPEC.loader is None:
    raise ImportError(f"cannot load {_ICON_RESOURCES_PATH}")
_ICON_RESOURCES = importlib.util.module_from_spec(_ICON_SPEC)
_ICON_SPEC.loader.exec_module(_ICON_RESOURCES)

MODULE_VERSION_CODE = 215
MODULE_VERSION_NAME = "0.2.15-dev"
FARM_VERSION = "0.1.169"
WELFARE_VERSION = "0.5.67"

NS = "http://schemas.android.com/apk/res/android"

TYPE_REFERENCE = 0x01
TYPE_STRING = 0x03
TYPE_INT_DEC = 0x10
TYPE_INT_BOOLEAN = 0x12

# resource map：带 android: 命名空间的属性 ID，严格升序
# 顺序必须与字符串池里属性名的登记顺序完全一致
RES_ATTRS = [
    ("label", 0x01010001, TYPE_STRING),
    ("icon", 0x01010002, TYPE_REFERENCE),
    ("name", 0x01010003, TYPE_STRING),
    ("exported", 0x01010010, TYPE_INT_BOOLEAN),
    ("authorities", 0x01010018, TYPE_STRING),
    ("description", 0x01010020, TYPE_STRING),
    ("path", 0x0101002a, TYPE_STRING),
    ("minSdkVersion", 0x0101020c, TYPE_INT_DEC),
    ("versionCode", 0x0101021b, TYPE_INT_DEC),
    ("versionName", 0x0101021c, TYPE_STRING),
    ("targetSdkVersion", 0x01010270, TYPE_INT_DEC),
    ("allowBackup", 0x01010280, TYPE_INT_BOOLEAN),
]
RES_INDEX = {n: i for i, (n, _, _) in enumerate(RES_ATTRS)}
RES_TYPES = {n: t for n, _, t in RES_ATTRS}

strings = []
string_index = {}


def S(s):
    if s in string_index:
        return string_index[s]
    idx = len(strings)
    strings.append(s)
    string_index[s] = idx
    return idx


def u16(v):
    return struct.pack("<H", v & 0xFFFF)


def u8(v):
    return struct.pack("<B", v & 0xFF)


def u32(v):
    return struct.pack("<I", v & 0xFFFFFFFF)


def build_ns_chunk(chunk_type, prefix, uri):
    return (u16(chunk_type) + u16(16) + u32(24) + u32(1) + u32(0xFFFFFFFF)
            + u32(S(prefix)) + u32(S(uri)))


def build_start_tag(tag, attrs):
    chunks = b""
    for (name, value, with_ns) in attrs:
        if with_ns:
            ns_idx = S(NS)
            dtype = RES_TYPES[name]
            if dtype == TYPE_STRING:
                val = S(value)
                raw = val
            else:
                val = int(value)
                raw = 0xFFFFFFFF
        else:
            ns_idx = 0xFFFFFFFF
            dtype = TYPE_STRING
            val = S(value)
            raw = val
        chunks += u32(ns_idx) + u32(S(name)) + u32(raw)
        chunks += u16(8) + u8(0) + u8(dtype) + u32(val)

    total = 16 + 20 + len(chunks)
    out = u16(0x0102) + u16(16) + u32(total)
    out += u32(1) + u32(0xFFFFFFFF)          # lineNumber, comment
    out += u32(0xFFFFFFFF) + u32(S(tag))     # tag ns (none), tag name
    out += u16(20) + u16(20)                 # attributeStart, attributeSize
    out += u16(len(attrs)) + u16(0) + u16(0) + u16(0)
    out += chunks
    assert len(out) == total, (len(out), total)
    return out


def build_end_tag(tag):
    return (u16(0x0103) + u16(16) + u32(24) + u32(1) + u32(0xFFFFFFFF)
            + u32(0xFFFFFFFF) + u32(S(tag)))


def build_pool(strs):
    data = b""
    offsets = []
    for s in strs:
        offsets.append(len(data))
        data += u16(len(s.encode("utf-16-le")) // 2) + s.encode("utf-16-le") + b"\x00\x00"
    while len(data) % 4:
        data += b"\x00"
    header_size = 28
    strings_start = header_size + 4 * len(strs)
    chunk_size = strings_start + len(data)
    out = u16(0x0001) + u16(header_size) + u32(chunk_size)
    out += u32(len(strs)) + u32(0) + u32(0x00000000)
    out += u32(strings_start) + u32(0)
    for o in offsets:
        out += u32(o)
    return out + data


def manifest():
    for name, _, _ in RES_ATTRS:
        S(name)
    body = build_ns_chunk(0x0100, "android", NS)
    body += build_start_tag("manifest", [("package", "io.eta.quarkfarm", False),
        ("versionCode", MODULE_VERSION_CODE, True), ("versionName", MODULE_VERSION_NAME, True)])
    body += build_start_tag("uses-sdk", [("minSdkVersion", 24, True), ("targetSdkVersion", 34, True)])
    body += build_end_tag("uses-sdk")
    for perm in ("android.permission.POST_NOTIFICATIONS", "android.permission.RECEIVE_BOOT_COMPLETED"):
        body += build_start_tag("uses-permission", [("name", perm, True)]) + build_end_tag("uses-permission")
    body += build_start_tag("queries", [])
    body += build_start_tag("package", [("name", "com.quark.browser", True)]) + build_end_tag("package")
    body += build_end_tag("queries")
    body += build_start_tag("application", [("label", "夸克芭芭农场助手", True),
        ("icon", _ICON_RESOURCES.ICON_RESOURCE_ID, True),
        ("description", "仅在夸克芭芭农场显示状态及手动签到入口", True), ("allowBackup", 0, True)])
    body += build_start_tag("provider", [("name", "io.eta.quarkfarm.DoneProvider", True),
        ("exported", -1, True), ("authorities", "io.eta.quarkfarm.autodone", True)])
    body += build_start_tag("grant-uri-permission", [("path", "/visibility", True)]) + build_end_tag("grant-uri-permission")
    body += build_end_tag("provider")
    body += build_start_tag("receiver", [("name", "io.eta.quarkfarm.DoneProvider$VisibilityReceiver", True), ("exported", 0, True)])
    body += build_start_tag("intent-filter", [])
    for action in ("android.intent.action.BOOT_COMPLETED", "android.intent.action.MY_PACKAGE_REPLACED"):
        body += build_start_tag("action", [("name", action, True)]) + build_end_tag("action")
    body += build_end_tag("intent-filter") + build_end_tag("receiver")
    body += build_start_tag("receiver", [("name", "io.eta.quarkfarm.DoneProvider$CompletionRelay", True), ("exported", -1, True)])
    body += build_start_tag("intent-filter", [])
    body += build_start_tag("action", [("name", "io.eta.quarkfarm.action.AUTO_DONE_BIND", True)]) + build_end_tag("action")
    body += build_end_tag("intent-filter") + build_end_tag("receiver")
    body += build_end_tag("application") + build_end_tag("manifest")
    body += build_ns_chunk(0x0101, "android", NS)
    ids = b"".join(u32(i) for _, i, _ in RES_ATTRS)
    content = build_pool(strings) + u16(0x0180) + u16(8) + u32(8+len(ids)) + ids + body
    return u16(3) + u16(8) + u32(8+len(content)) + content


def _require_source_version(raw, marker, name):
    marker = marker.encode("utf-8")
    count = raw.count(marker)
    if count != 1:
        raise ValueError(
            f"{name}: source must contain exactly one stable version marker "
            f"{marker.decode('utf-8')!r}; found {count}"
        )


def asset_bytes(name):
    """Read an asset byte-for-byte; stable versions belong to the JS sources."""
    raw = (BASE_DIR / name).read_bytes()
    if name == "farm.js":
        _require_source_version(raw, f"v{FARM_VERSION}", name)
    elif name == "welfare.js":
        _require_source_version(raw, f"const VERSION = '{WELFARE_VERSION}';", name)
    return raw


def _aligned_extra(offset, filename):
    """Return a ZIP extra field that aligns the following file data to 4 bytes."""
    name_len = len(filename.encode("utf-8"))
    # Local-file header = 30 bytes + name + (field header 4 + padding).
    padding = (-(offset + 30 + name_len + 4)) % 4
    return struct.pack("<HH", 0xD935, padding) + (b"\0" * padding)


def _writestr_stored_aligned(apk, filename, data):
    info = zipfile.ZipInfo(filename)
    info.compress_type = zipfile.ZIP_STORED
    info.extra = _aligned_extra(apk.fp.tell(), filename)
    apk.writestr(info, data)


def _required_icon_files():
    files = [BASE_DIR / relative for relative in _ICON_RESOURCES.ICON_FILES]
    missing = [str(path) for path in files if not path.is_file()]
    if missing:
        raise FileNotFoundError(
            "cannot build APK: all five launcher PNGs are required; missing: "
            + ", ".join(missing)
        )
    return files


def pack_apk(dex_path, output_path):
    """Forward-build the APK and fail before opening it if any icon is absent."""
    icon_files = _required_icon_files()
    farm_js = asset_bytes("farm.js")
    welfare_js = asset_bytes("welfare.js")
    with zipfile.ZipFile(output_path, "w", zipfile.ZIP_DEFLATED) as apk:
        apk.writestr("AndroidManifest.xml", manifest())
        _writestr_stored_aligned(apk, "resources.arsc", _ICON_RESOURCES.build_arsc())
        apk.write(dex_path, "classes.dex")
        apk.writestr("assets/farm.js", farm_js)
        apk.writestr("assets/welfare.js", welfare_js)
        apk.write(BASE_DIR / "manure.js", "assets/manure.js")
        for relative, source in zip(_ICON_RESOURCES.ICON_FILES, icon_files):
            apk.write(source, relative)
        for name, text in {
            "java_init.list": "io.eta.quarkfarm.Entry\n",
            "scope.list": "com.quark.browser\n",
            "module.prop": "minApiVersion=101\ntargetApiVersion=102\nstaticScope=true\nexceptionMode=protective\n"
        }.items():
            apk.writestr("META-INF/xposed/" + name, text)


if __name__ == '__main__':
    import sys
    pack_apk(sys.argv[1], sys.argv[2])
