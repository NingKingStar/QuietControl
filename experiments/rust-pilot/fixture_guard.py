"""Refuse standalone UI on the input desktop or outside the restricted job."""
import ctypes as c
import sys


def require_isolation():
    user = c.WinDLL("user32")
    kernel = c.WinDLL("kernel32")
    user.GetThreadDesktop.restype = c.c_void_p
    desk = c.c_void_p(user.GetThreadDesktop(kernel.GetCurrentThreadId()))
    name = c.create_unicode_buffer(128)
    value, size = c.c_uint(1), c.c_uint()
    if not (desk.value and user.GetUserObjectInformationW(desk, 2, name, c.sizeof(name), c.byref(size))
            and name.value.startswith("QuietControl-")
            and user.GetUserObjectInformationW(desk, 6, c.byref(value), 4, c.byref(size))
            and value.value == 0
            and kernel.QueryInformationJobObject(None, 4, c.byref(value), 4, c.byref(size))
            and value.value == 223):
        sys.exit(3)
