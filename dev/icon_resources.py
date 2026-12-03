#!/usr/bin/env python3
"""Build the small resources.arsc used by QuarkFarmPilot's launcher icon.

The APK is assembled without aapt.  This module deliberately emits one
package (0x7f), one drawable type (0x02), and the five density variants of
resource entry 0, so the manifest can use 0x7f020000 as a real reference.
The PNG payloads themselves are supplied by the caller in res/drawable-*/.
"""

from __future__ import annotations

import os
import struct
import sys
from typing import Iterable

PACKAGE_ID = 0x7F
DRAWABLE_TYPE_ID = 0x02
ICON_ENTRY_ID = 0x00
ICON_RESOURCE_ID = (PACKAGE_ID << 24) | (DRAWABLE_TYPE_ID << 16) | ICON_ENTRY_ID

# Android ResTable_config density values, in the same order as the APK paths.
ICON_VARIANTS = (
    ("mdpi", 160),
    ("hdpi", 240),
    ("xhdpi", 320),
    ("xxhdpi", 480),
    ("xxxhdpi", 640),
)
ICON_FILES = tuple(f"res/drawable-{name}/ic_launcher.png" for name, _ in ICON_VARIANTS)
PACKAGE_NAME = "io.eta.quarkfarm"


def u16(value: int) -> bytes:
    return struct.pack("<H", value & 0xFFFF)


def u32(value: int) -> bytes:
    return struct.pack("<I", value & 0xFFFFFFFF)


def _utf8_pool(items: Iterable[str]) -> bytes:
    """Return an Android UTF-8 string-pool chunk."""
    values = list(items)
    data = bytearray()
    offsets = []
    for text in values:
        encoded = text.encode("utf-8")
        # The compact one-byte lengths are sufficient for every path here.
        if len(text) >= 128 or len(encoded) >= 128:
            raise ValueError("resource string is too long for the compact pool")
        offsets.append(len(data))
        data.extend((len(text), len(encoded)))
        data.extend(encoded)
        data.append(0)
    while len(data) % 4:
        data.append(0)

    header_size = 28
    strings_start = header_size + 4 * len(values)
    chunk_size = strings_start + len(data)
    header = (
        u16(0x0001) + u16(header_size) + u32(chunk_size)
        + u32(len(values)) + u32(0) + u32(0x00000100)
        + u32(strings_start) + u32(0)
    )
    return header + b"".join(u32(offset) for offset in offsets) + bytes(data)


def _empty_pool() -> bytes:
    return _utf8_pool(())


def _type_spec() -> bytes:
    # One entry (index 0), with no public flag.
    body = bytes((DRAWABLE_TYPE_ID, 0)) + u16(0) + u32(1) + u32(0)
    return u16(0x0202) + u16(16) + u32(8 + len(body)) + body


def _type_chunk(density: int, file_index: int) -> bytes:
    """Build one ResTable_type chunk for drawable/ic_launcher."""
    config = bytearray(64)
    struct.pack_into("<I", config, 0, len(config))
    # ResTable_config.density is the 16-bit field at offset 14.
    struct.pack_into("<H", config, 14, density)

    # ResTable_entry followed by Res_value(TYPE_STRING, global path index).
    entry = (
        u16(8) + u16(0) + u32(0)
        + u16(8) + bytes((0, 0x03)) + u32(file_index)
    )
    # Chunk header (84 bytes) + the entry-offset array (4 bytes).
    entries_start = 84 + 4
    body = (
        bytes((DRAWABLE_TYPE_ID, 0)) + u16(0) + u32(1) + u32(entries_start)
        + bytes(config) + u32(0) + entry
    )
    chunk = u16(0x0201) + u16(84) + u32(8 + len(body)) + body
    assert len(chunk) == 84 + 4 + len(entry)
    assert struct.unpack_from("<I", chunk, 16)[0] == entries_start
    return chunk


def build_arsc() -> bytes:
    """Return a deterministic, STORED-ready resources.arsc binary."""
    global_pool = _utf8_pool(ICON_FILES)
    type_pool = _utf8_pool(("attr", "drawable"))
    key_pool = _utf8_pool(("ic_launcher",))

    package_chunks = type_pool + key_pool + _type_spec()
    package_chunks += b"".join(
        _type_chunk(density, index)
        for index, (_, density) in enumerate(ICON_VARIANTS)
    )

    encoded_name = PACKAGE_NAME.encode("utf-16-le") + b"\x00\x00"
    name_field = encoded_name + b"\x00" * (256 - len(encoded_name))
    package_header_size = 288
    package_size = package_header_size + len(package_chunks)
    package_header = (
        u16(0x0200) + u16(package_header_size) + u32(package_size)
        + u32(PACKAGE_ID) + name_field
        # typeStrings, lastPublicType, keyStrings, lastPublicKey, typeIdOffset
        + u32(package_header_size) + u32(0)
        + u32(package_header_size + len(type_pool)) + u32(0) + u32(0)
    )
    assert len(package_header) == package_header_size
    package = package_header + package_chunks

    # ResTable_header is 12 bytes; packageCount must follow it immediately.
    body = global_pool + package
    table = u16(0x0002) + u16(12) + u32(12 + len(body)) + u32(1) + body
    assert len(table) == 12 + len(body)
    return table


def main() -> None:
    output = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
        os.environ.get("QFP_BUILD_DIR", "build"), "resources.arsc"
    )
    data = build_arsc()
    os.makedirs(os.path.dirname(output) or ".", exist_ok=True)
    with open(output, "wb") as stream:
        stream.write(data)
    print(f"generated {output} ({len(data)} bytes)")


if __name__ == "__main__":
    main()
