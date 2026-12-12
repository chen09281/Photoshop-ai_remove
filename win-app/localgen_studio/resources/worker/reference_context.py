import io

from PIL import Image


def add_reference_context(image, mask, references):
    """将参考图放在画布下方受保护的区域，供单图修复模型参考。返回前裁掉该区域。"""
    if not references:
        return image, mask
    if len(references) > 4:
        raise ValueError("最多支持 4 张参考图")
    w, h = image.size
    strip = max(32, min(256, (h // 64) * 16))
    context = Image.new("RGB", (w, h + strip), (127, 127, 127))
    context.paste(image)
    edit_mask = Image.new("L", context.size, 0)
    edit_mask.paste(mask)
    slot = w // len(references)
    for idx, data in enumerate(references):
        try:
            with Image.open(io.BytesIO(data)) as ref:
                ref.thumbnail((slot, strip), Image.Resampling.LANCZOS)
                x = idx * slot + (slot - ref.width) // 2
                y = h + (strip - ref.height) // 2
                context.paste(ref.convert("RGB"), (x, y))
        except OSError as exc:
            raise ValueError(f"第 {idx + 1} 张参考图无法读取") from exc
    return context, edit_mask
