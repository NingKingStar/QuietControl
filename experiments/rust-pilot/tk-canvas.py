"""Real Tk Canvas without native UIA buttons. Disposable test process only."""
import ctypes as c
import os
import sys
from pathlib import Path

from fixture_guard import require_isolation

require_isolation()

c.WinDLL("user32").SetProcessDpiAwarenessContext(c.c_void_p(-4))
import tkinter as tk

app = tk.Tk()
app.title("QC Canvas " + str(os.getpid()))
app.geometry("480x300+70+70")
canvas = tk.Canvas(app, width=480, height=300, borderwidth=0, highlightthickness=0,
                   background="#f8fafc")
canvas.pack(fill="both", expand=True)
canvas.create_text(240, 42, text="订单确认", font=("Microsoft YaHei UI", 14))
left = canvas.create_rectangle(48, 100, 208, 202, width=0, fill="#1865c7")
right = canvas.create_rectangle(272, 100, 432, 202, width=0, fill="#d94d37")
folder = Path(sys.executable).parent

def decide(event):
    target = "unknown"
    if 100 < event.y < 202 and 48 < event.x < 208:
        target = "left"
        canvas.itemconfigure(left, fill="#1c9960")
    elif 100 < event.y < 202 and 272 < event.x < 432:
        target = "right"
    with (folder / "receipt.txt").open("a", encoding="utf-8") as receipt:
        print(target, file=receipt)

canvas.bind("<ButtonRelease-1>", decide)
app.after(60000, app.destroy)
app.mainloop()
