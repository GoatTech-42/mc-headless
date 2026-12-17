#!/usr/bin/env python3
"""Capture one bounded PNG from the container's local Minecraft Xvfb display."""
import ctypes as C
import struct
import sys
import zlib


class Image(C.Structure):
    _fields_ = [('width', C.c_int), ('height', C.c_int), ('xoffset', C.c_int), ('format', C.c_int),
                ('data', C.c_void_p), ('byte_order', C.c_int), ('bitmap_unit', C.c_int),
                ('bitmap_bit_order', C.c_int), ('bitmap_pad', C.c_int), ('depth', C.c_int),
                ('bytes_per_line', C.c_int), ('bits_per_pixel', C.c_int),
                ('red_mask', C.c_ulong), ('green_mask', C.c_ulong), ('blue_mask', C.c_ulong)]


def bind(lib, name, result, *args):
    f = getattr(lib, name)
    f.restype = result
    f.argtypes = args
    return f


def grab(display_name):
    lib = C.CDLL('libX11.so.6')
    p, n, u, ul = C.c_void_p, C.c_int, C.c_uint, C.c_ulong
    open_display = bind(lib, 'XOpenDisplay', p, C.c_char_p)
    close_display = bind(lib, 'XCloseDisplay', n, p)
    root_window = bind(lib, 'XDefaultRootWindow', ul, p)
    default_screen = bind(lib, 'XDefaultScreen', n, p)
    width = bind(lib, 'XDisplayWidth', n, p, n)
    height = bind(lib, 'XDisplayHeight', n, p, n)
    get_image = bind(lib, 'XGetImage', C.POINTER(Image), p, ul, n, n, u, u, ul, n)
    destroy = bind(lib, 'XDestroyImage', n, C.POINTER(Image))
    display = open_display(display_name.encode('ascii'))
    if not display:
        raise ValueError('Minecraft display unavailable')
    image = None
    try:
        screen = default_screen(display)
        w, h = width(display, screen), height(display, screen)
        if not 0 < w <= 2560 or not 0 < h <= 1440:
            raise ValueError('Minecraft display dimensions out of bounds')
        image = get_image(display, root_window(display), 0, 0, w, h, C.c_ulong(-1).value, 2)
        if not image:
            raise ValueError('Minecraft display has no frame')
        frame = image.contents
        if not (frame.bits_per_pixel == 32 and frame.byte_order == 0 and
                (frame.red_mask, frame.green_mask, frame.blue_mask) == (0xff0000, 0xff00, 0xff) and
                4*w <= frame.bytes_per_line <= 16384):
            raise ValueError('Unsupported Xvfb pixel format')
        step = max(1, (w + 639) // 640, (h + 359) // 360)
        dw, dh = w // step, h // step
        rows = []
        sample = step * 4
        for y in range(0, dh * step, step):
            raw = C.string_at(frame.data + y * frame.bytes_per_line, 4*w)
            rgb = bytearray(dw*3)
            rgb[0::3] = raw[2:sample*dw:sample]
            rgb[1::3] = raw[1:sample*dw:sample]
            rgb[2::3] = raw[0:sample*dw:sample]
            rows.append(b'\0' + rgb)
        def chunk(tag, data):
            return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data))
        return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', dw, dh, 8, 2, 0, 0, 0)) +
                chunk(b'IDAT', zlib.compress(b''.join(rows), 2)) + chunk(b'IEND', b''))
    finally:
        if image:
            destroy(image)
        close_display(display)


if __name__ == '__main__':
    # Never accept a remote X11 hostname. The live worker owns :99.
    import re
    if len(sys.argv) != 2 or not re.fullmatch(r':[0-9]{1,3}', sys.argv[1]):
        sys.exit(2)
    try:
        sys.stdout.buffer.write(grab(sys.argv[1]))
    except (OSError, ValueError):
        sys.exit(1)
