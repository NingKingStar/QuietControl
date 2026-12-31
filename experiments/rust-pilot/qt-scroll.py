"""Isolated Qt item view with a non-native scrollbar and independent receipt."""
from pathlib import Path
import os
import sys
from fixture_guard import require_isolation
require_isolation()

from PySide6.QtCore import QTimer, QSize
from PySide6.QtGui import QColor
from PySide6.QtWidgets import QApplication, QListWidget, QListWidgetItem, QAbstractItemView

app = QApplication([])
view = QListWidget()
view.setWindowTitle("QC Scroll " + str(os.getpid()))
view.setAccessibleName("Order list")
view.setVerticalScrollMode(QAbstractItemView.ScrollPerPixel)
view.setSelectionMode(QAbstractItemView.NoSelection)
for i in range(120):
    item = QListWidgetItem(f"Item {i:03}    " + "W" * (1 + (i * 5) % 21))
    item.setSizeHint(QSize(300, 24))
    item.setBackground(QColor(165 + i % 81, 230 - i % 79, 231))
    view.addItem(item)
view.resize(420, 440)

def record(value):
    with Path(sys.executable).with_name("wheel.txt").open("a", encoding="ascii") as output:
        print(value, file=output)

view.verticalScrollBar().valueChanged.connect(record)
view.show()
QTimer.singleShot(45000, app.quit)
sys.exit(app.exec())
