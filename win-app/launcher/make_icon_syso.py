"""生成 LocalGen Studio 高清多尺寸图标 (app.png / app.ico) 与 Windows PE COFF 资源文件 (rsrc_windows_amd64.syso)"""

import io
import math
from pathlib import Path
import struct
from PIL import Image, ImageDraw, ImageFilter


def render_icon_master(size: int = 1024) -> Image.Image:
    """绘制 1024x1024 超采样蓝紫渐变圆角 AI 四角星光图标"""
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    pad = int(size * 0.06)
    radius = int(size * 0.22)

    # 1. 对角蓝紫渐变底图
    grad = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    px = grad.load()
    for y in range(size):
        ty = y / (size - 1)
        for x in range(size):
            tx = x / (size - 1)
            t = 0.55 * tx + 0.45 * ty
            # #1d4ed8 (深科技蓝) -> #6366f1 (靛紫) -> #a855f7 (霓虹紫)
            if t < 0.5:
                k = t * 2.0
                r = int(24 + (99 - 24) * k)
                g = int(105 + (102 - 105) * k)
                b = int(238 + (241 - 238) * k)
            else:
                k = (t - 0.5) * 2.0
                r = int(99 + (168 - 99) * k)
                g = int(102 + (85 - 102) * k)
                b = int(241 + (247 - 241) * k)
            px[x, y] = (r, g, b, 255)

    # 2. 圆角遮罩
    mask = Image.new("L", (size, size), 0)
    mdraw = ImageDraw.Draw(mask)
    mdraw.rounded_rectangle([pad, pad, size - pad, size - pad], radius=radius, fill=255)
    img.paste(grad, (0, 0), mask)

    # 3. 顶部柔和玻璃高光与边框
    gloss = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    gdraw = ImageDraw.Draw(gloss)
    gdraw.ellipse([pad - size * 0.1, pad - size * 0.35, size - pad + size * 0.1, size * 0.52], fill=(255, 255, 255, 42))
    gloss = gloss.filter(ImageFilter.GaussianBlur(radius=size * 0.03))
    img = Image.alpha_composite(img, Image.composite(gloss, Image.new("RGBA", (size, size), (0, 0, 0, 0)), mask))

    border_layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    bdraw = ImageDraw.Draw(border_layer)
    bdraw.rounded_rectangle(
        [pad + 4, pad + 4, size - pad - 4, size - pad - 4],
        radius=radius - 3,
        outline=(255, 255, 255, 72),
        width=max(4, int(size * 0.012)),
    )
    img = Image.alpha_composite(img, border_layer)

    # 4. 辅助函数：绘制经典锐利内凹四芒 AI 星光（类似 Photoshop 创成式填充 / Gemini 星光质感）
    def star_polygon(cx: float, cy: float, outer_r: float, inner_r: float, steps: int = 120):
        # 使用 4 段二次贝塞尔曲线连接 4 个锐利星尖，腰部向内优雅收窄
        tips = [
            (cx, cy - outer_r),  # 上
            (cx + outer_r, cy),  # 右
            (cx, cy + outer_r),  # 下
            (cx - outer_r, cy),  # 左
        ]
        ctrls = [
            (cx + inner_r, cy - inner_r),  # 右上内凹控制点
            (cx + inner_r, cy + inner_r),  # 右下
            (cx - inner_r, cy + inner_r),  # 左下
            (cx - inner_r, cy - inner_r),  # 左上
        ]
        pts = []
        seg_steps = max(12, steps // 4)
        for idx in range(4):
            p0 = tips[idx]
            p1 = ctrls[idx]
            p2 = tips[(idx + 1) % 4]
            for s_i in range(seg_steps):
                t = s_i / seg_steps
                mt = 1.0 - t
                x = mt * mt * p0[0] + 2 * mt * t * p1[0] + t * t * p2[0]
                y = mt * mt * p0[1] + 2 * mt * t * p1[1] + t * t * p2[1]
                pts.append((x, y))
        return pts

    glow_layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    star_layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    glow_draw = ImageDraw.Draw(glow_layer)
    star_draw = ImageDraw.Draw(star_layer)

    # 主星光（居中略偏左，星尖锐利饱满）
    main_pts = star_polygon(size * 0.44, size * 0.53, size * 0.33, size * 0.045)
    glow_draw.polygon(main_pts, fill=(196, 232, 255, 220))
    star_draw.polygon(main_pts, fill=(255, 255, 255, 252))

    # 右上伴星
    sub_pts = star_polygon(size * 0.72, size * 0.29, size * 0.145, size * 0.022)
    glow_draw.polygon(sub_pts, fill=(232, 212, 255, 210))
    star_draw.polygon(sub_pts, fill=(255, 255, 255, 245))

    # 右下微星
    tiny_pts = star_polygon(size * 0.74, size * 0.71, size * 0.085, size * 0.014)
    glow_draw.polygon(tiny_pts, fill=(185, 225, 255, 195))
    star_draw.polygon(tiny_pts, fill=(255, 255, 255, 235))

    glow_layer = glow_layer.filter(ImageFilter.GaussianBlur(radius=size * 0.038))
    img = Image.alpha_composite(img, glow_layer)
    img = Image.alpha_composite(img, star_layer)
    return img


def build_ico_bytes(master: Image.Image, sizes=(256, 128, 64, 48, 32, 16)) -> tuple[bytes, list[tuple[int, bytes]]]:
    """将多尺寸 PNG 打包为标准 Windows ICO 文件并返回每个尺寸原始字节"""
    png_entries: list[tuple[int, bytes]] = []
    for s in sizes:
        resized = master.resize((s, s), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        resized.save(buf, format="PNG")
        png_entries.append((s, buf.getvalue()))

    count = len(png_entries)
    header = struct.pack("<HHH", 0, 1, count)
    dir_entries = []
    offset = 6 + 16 * count
    blobs = []
    for s, data in png_entries:
        dim = 0 if s >= 256 else s
        dir_entries.append(struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(data), offset))
        offset += len(data)
        blobs.append(data)

    return header + b"".join(dir_entries) + b"".join(blobs), png_entries


def build_coff_rsrc_syso(png_entries: list[tuple[int, bytes]]) -> bytes:
    """
    构建符合 Microsoft PE/COFF x86-64 规范的 .rsrc 目标文件 (.syso)，
    内含 RT_ICON (3) 与 RT_GROUP_ICON (14, ID=1) 资源，Go 链接器会自动将其编入 .exe 图标。
    """
    # 构建 GRPICONDIR + GRPICONDIRENTRY（每个图标 ID 从 1 递增）
    grp_header = struct.pack("<HHH", 0, 1, len(png_entries))
    grp_items = []
    for idx, (s, data) in enumerate(png_entries, start=1):
        dim = 0 if s >= 256 else s
        grp_items.append(struct.pack("<BBBBHHIH", dim, dim, 0, 0, 1, 32, len(data), idx))
    grp_icon_blob = grp_header + b"".join(grp_items)

    # 资源树结构：
    # Level 1 (Type): RT_ICON (3), RT_GROUP_ICON (14)
    # Level 2 (Name/ID): RT_ICON -> 1..N; RT_GROUP_ICON -> 1
    # Level 3 (Lang): 0x0409 (en-US / neutral)
    rt_icon_items = [(idx, blob) for idx, (_s, blob) in enumerate(png_entries, start=1)]
    rt_group_items = [(1, grp_icon_blob)]

    # 按类型 ID 升序排列：3, 14
    types = [
        (3, rt_icon_items),
        (14, rt_group_items),
    ]

    # 计算目录区布局
    # IMAGE_RESOURCE_DIRECTORY = 16 bytes; IMAGE_RESOURCE_DIRECTORY_ENTRY = 8 bytes
    # IMAGE_RESOURCE_DATA_ENTRY = 16 bytes
    rsrc = bytearray()

    def _dir_header(num_id: int) -> bytes:
        return struct.pack("<IIHHHH", 0, 0, 0, 0, 0, num_id)

    # 预计算偏移
    # Root dir
    root_off = 0
    root_size = 16 + 8 * len(types)

    # Level 2 dirs (one per type)
    l2_offs = {}
    cur = root_size
    for type_id, items in types:
        l2_offs[type_id] = cur
        cur += 16 + 8 * len(items)

    # Level 3 dirs (one per item)
    l3_offs = {}
    for type_id, items in types:
        for item_id, _blob in items:
            l3_offs[(type_id, item_id)] = cur
            cur += 16 + 8  # 1 lang entry

    # Data entries (one per item)
    data_entry_offs = {}
    for type_id, items in types:
        for item_id, _blob in items:
            data_entry_offs[(type_id, item_id)] = cur
            cur += 16

    # Raw payload blobs (8-byte aligned)
    payload_offs = {}
    for type_id, items in types:
        for item_id, blob in items:
            if cur % 8 != 0:
                cur += 8 - (cur % 8)
            payload_offs[(type_id, item_id)] = cur
            cur += len(blob)

    # 写入 Root dir
    rsrc += _dir_header(len(types))
    for type_id, _items in types:
        rsrc += struct.pack("<II", type_id, 0x80000000 | l2_offs[type_id])

    # 写入 Level 2 dirs
    for type_id, items in types:
        assert len(rsrc) == l2_offs[type_id]
        rsrc += _dir_header(len(items))
        for item_id, _blob in items:
            rsrc += struct.pack("<II", item_id, 0x80000000 | l3_offs[(type_id, item_id)])

    # 写入 Level 3 dirs
    for type_id, items in types:
        for item_id, _blob in items:
            assert len(rsrc) == l3_offs[(type_id, item_id)]
            rsrc += _dir_header(1)
            rsrc += struct.pack("<II", 0x0409, data_entry_offs[(type_id, item_id)])

    # 写入 Data entries（OffsetToData 先填相对于 .rsrc 节的偏移，由 COFF Relocation IMAGE_REL_AMD64_ADDR32NB (3) 重定位为最终 RVA！）
    relocs = []
    for type_id, items in types:
        for item_id, blob in items:
            assert len(rsrc) == data_entry_offs[(type_id, item_id)]
            reloc_vaddr = len(rsrc)
            rsrc += struct.pack("<IIII", payload_offs[(type_id, item_id)], len(blob), 0, 0)
            # IMAGE_RELOCATION: VirtualAddress(4), SymbolTableIndex(4), Type(2) -> 10 bytes
            # Symbol index 0 = ".rsrc" section symbol; Type 3 = IMAGE_REL_AMD64_ADDR32NB
            relocs.append(struct.pack("<IIH", reloc_vaddr, 0, 3))

    # 写入 Raw payloads
    for type_id, items in types:
        for item_id, blob in items:
            while len(rsrc) < payload_offs[(type_id, item_id)]:
                rsrc.append(0)
            rsrc += blob

    # 4 字节对齐节尾
    while len(rsrc) % 4 != 0:
        rsrc.append(0)

    # 组装 COFF Object (x86-64: Machine=0x8664)
    file_hdr_size = 20
    sec_hdr_size = 40
    raw_data_ptr = file_hdr_size + sec_hdr_size
    reloc_ptr = raw_data_ptr + len(rsrc)
    symtab_ptr = reloc_ptr + len(relocs) * 10

    # IMAGE_FILE_HEADER (20 bytes)
    coff_hdr = struct.pack(
        "<HHIIIHH",
        0x8664,        # Machine: AMD64
        1,             # NumberOfSections
        0,             # TimeDateStamp
        symtab_ptr,    # PointerToSymbolTable
        1,             # NumberOfSymbols
        0,             # SizeOfOptionalHeader
        0,             # Characteristics
    )

    # IMAGE_SECTION_HEADER (40 bytes)
    # Characteristics: IMAGE_SCN_CNT_INITIALIZED_DATA (0x40) | IMAGE_SCN_MEM_READ (0x40000000) | IMAGE_SCN_ALIGN_4BYTES (0x00300000)
    sec_hdr = struct.pack(
        "<8sIIIIIIHHI",
        b".rsrc\x00\x00\x00",
        0,             # VirtualSize (0 in obj)
        0,             # VirtualAddress
        len(rsrc),     # SizeOfRawData
        raw_data_ptr,  # PointerToRawData
        reloc_ptr,     # PointerToRelocations
        0,             # PointerToLinenumbers
        len(relocs),   # NumberOfRelocations
        0,             # NumberOfLinenumbers
        0x40300040,    # Characteristics
    )

    # 1 Symbol: ".rsrc" (18 bytes) + StringTable size (4 bytes = 4)
    sym_rsrc = struct.pack("<8sIHhBB", b".rsrc\x00\x00\x00", 0, 1, 0, 3, 0)
    str_tab = struct.pack("<I", 4)

    return coff_hdr + sec_hdr + bytes(rsrc) + b"".join(relocs) + sym_rsrc + str_tab


def main():
    launcher_dir = Path(__file__).resolve().parent
    res_dir = launcher_dir.parent / "localgen_studio" / "resources"
    res_dir.mkdir(parents=True, exist_ok=True)

    master = render_icon_master(1024)
    master.resize((256, 256), Image.Resampling.LANCZOS).save(res_dir / "app.png", format="PNG")

    ico_bytes, png_entries = build_ico_bytes(master)
    (launcher_dir / "app.ico").write_bytes(ico_bytes)
    (res_dir / "app.ico").write_bytes(ico_bytes)

    syso_bytes = build_coff_rsrc_syso(png_entries)
    syso_path = launcher_dir / "rsrc_windows_amd64.syso"
    syso_path.write_bytes(syso_bytes)
    print(f"OK: app.ico ({len(ico_bytes)} bytes), rsrc_windows_amd64.syso ({len(syso_bytes)} bytes)")


if __name__ == "__main__":
    main()
