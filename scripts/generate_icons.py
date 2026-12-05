#!/usr/bin/env python3
"""Generate deterministic anti-aliased PNG icons for Video Speed Controller."""

import math
import os
import struct
import zlib

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ICONS_DIR = os.path.join(ROOT_DIR, "icons")
ICON_SIZES = (16, 48, 128)


def write_png(path, width, height, rgba_bytes):
    def chunk(tag, data):
        return (
            struct.pack("!I", len(data))
            + tag
            + data
            + struct.pack("!I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    raw = bytearray()
    stride = width * 4
    for y in range(height):
        raw.append(0)
        raw.extend(rgba_bytes[y * stride : (y + 1) * stride])

    png = bytearray(b"\x89PNG\r\n\x1a\n")
    png.extend(chunk(b"IHDR", struct.pack("!IIBBBBB", width, height, 8, 6, 0, 0, 0)))
    png.extend(chunk(b"IDAT", zlib.compress(bytes(raw), 9)))
    png.extend(chunk(b"IEND", b""))
    with open(path, "wb") as f:
        f.write(png)


def in_triangle(px, py, ax, ay, bx, by, cx, cy):
    d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by)
    d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy)
    d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay)
    has_neg = (d1 < 0) or (d2 < 0) or (d3 < 0)
    has_pos = (d1 > 0) or (d2 > 0) or (d3 > 0)
    return not (has_neg and has_pos)


def rounded_rect_sdf(px, py, half_w, half_h, radius):
    dx = abs(px) - (half_w - radius)
    dy = abs(py) - (half_h - radius)
    outside = math.hypot(max(dx, 0.0), max(dy, 0.0))
    inside = min(max(dx, dy), 0.0)
    return outside + inside - radius


def render_icon(size):
    buf = bytearray(size * size * 4)
    samples = 4
    for y in range(size):
        for x in range(size):
            r_sum = g_sum = b_sum = a_sum = 0.0
            for sy in range(samples):
                for sx in range(samples):
                    u = (x + (sx + 0.5) / samples) / size
                    v = (y + (sy + 0.5) / samples) / size
                    cx = u - 0.5
                    cy = v - 0.5

                    dist = rounded_rect_sdf(cx, cy, 0.46, 0.46, 0.14)
                    if dist <= 0.0:
                        t = min(1.0, max(0.0, (u + v) * 0.5))
                        br = 79 * (1 - t) + 14 * t
                        bg = 70 * (1 - t) + 165 * t
                        bb = 229 * (1 - t) + 233 * t

                        t1 = in_triangle(u, v, 0.24, 0.27, 0.24, 0.73, 0.54, 0.50)
                        t2 = in_triangle(u, v, 0.50, 0.27, 0.50, 0.73, 0.80, 0.50)
                        if t1 or t2:
                            r_sum += 255
                            g_sum += 255
                            b_sum += 255
                            a_sum += 255
                        else:
                            r_sum += br
                            g_sum += bg
                            b_sum += bb
                            a_sum += 255

            n = samples * samples
            idx = (y * size + x) * 4
            if a_sum > 0:
                coverage = a_sum / 255.0
                buf[idx] = min(255, int(round(r_sum / coverage)))
                buf[idx + 1] = min(255, int(round(g_sum / coverage)))
                buf[idx + 2] = min(255, int(round(b_sum / coverage)))
                buf[idx + 3] = min(255, int(round(a_sum / n)))
            else:
                buf[idx : idx + 4] = b"\x00\x00\x00\x00"
    return bytes(buf)


def main():
    os.makedirs(ICONS_DIR, exist_ok=True)
    for size in ICON_SIZES:
        out_path = os.path.join(ICONS_DIR, f"icon{size}.png")
        write_png(out_path, size, size, render_icon(size))
        print(f"Generated {os.path.relpath(out_path, ROOT_DIR)} ({size}x{size})")


if __name__ == "__main__":
    main()
