"""Disposable Qt Widgets app. Only run on a QuietControl non-input desktop."""
import os
import sys
from pathlib import Path

from fixture_guard import require_isolation

require_isolation()

from PySide6.QtWidgets import (QApplication, QCheckBox, QLabel, QLineEdit,
                               QListWidget, QPushButton, QRadioButton, QVBoxLayout, QWidget)
from PySide6.QtCore import QTimer, Qt
from PySide6.QtGui import QPainter, QColor

app = QApplication([])
root = QWidget()
root.setWindowTitle("QC Qt " + str(os.getpid()))
box = QVBoxLayout(root)
folder = Path(sys.executable).parent

def add(widget, label):
    widget.setAccessibleName(label)
    box.addWidget(widget)
    return widget

def record(text):
    with (folder / "receipt.txt").open("a", encoding="utf-8") as f:
        print(text, file=f)

add(QLabel(str(os.getpid())), "Fixture identity")
field = add(QLineEdit(), "订单备注")
field.textChanged.connect(lambda text: record("edit:" + text))
second = add(QLineEdit(), "收件地址")
second.textChanged.connect(lambda text: record("address:" + text))
password = add(QLineEdit(), "Secure")
password.setEchoMode(QLineEdit.Password)
password.setText("DO_NOT_EXPOSE")
password.textChanged.connect(lambda _: record("password"))
check = add(QCheckBox("保留副本"), "保留副本")
check.toggled.connect(lambda on: record("copy:" + str(on)))
radio = add(QRadioButton("标准配送"), "标准配送")
radio.toggled.connect(lambda _: record("delivery"))
items = add(QListWidget(), "仓库")
items.addItems(["北仓", "南仓"])
items.itemSelectionChanged.connect(lambda: record("selected:" + ",".join(i.text() for i in items.selectedItems())))
items.itemActivated.connect(lambda _: record("unexpected activation"))
for _ in range(2):
    add(QCheckBox("重复项"), "重复项").toggled.connect(lambda _: record("duplicate"))
for enabled in (True, False):
    duplicate = add(QCheckBox("停用同名项"), "停用同名项")
    duplicate.setEnabled(enabled)
    duplicate.toggled.connect(lambda _: record("disabled peer"))
changing = add(QCheckBox("临时选项"), "临时选项")
changing.toggled.connect(lambda _: record("stale"))
def replace():
    if not (folder / "replace.signal").exists():
        return
    timer.stop()
    new = QCheckBox("临时选项")
    new.setAccessibleName("临时选项")
    new.toggled.connect(lambda _: record("replacement"))
    box.replaceWidget(changing, new)
    changing.hide()
    changing.deleteLater()
    new.show()
    QTimer.singleShot(100, lambda: (folder / "replaced.signal").write_text("ok"))
timer = QTimer(root)
timer.timeout.connect(replace)
timer.start(80)
class Canvas(QWidget):
    done = False

    def paintEvent(self, event):
        with QPainter(self) as painter:
            painter.setWindow(0, 0, 480, 300)
            painter.fillRect(0, 0, 480, 300, QColor("#f8fafc"))
            painter.fillRect(48, 100, 160, 102, QColor("#1c9960" if self.done else "#1865c7"))
            painter.fillRect(272, 100, 160, 102, QColor("#d94d37"))

    def mouseReleaseEvent(self, event):
        x = event.position().x() * 480 / self.width()
        y = event.position().y() * 300 / self.height()
        self.done = event.button() == Qt.LeftButton and 48 < x < 208 and 100 < y < 202
        record("left" if self.done else "wrong")
        self.update()


def submit():
    record("sent:" + "|".join([
        field.text(), second.text(), str(check.isChecked()), str(radio.isChecked()),
        ",".join(i.text() for i in items.selectedItems())]))
    for i in range(box.count()):
        box.itemAt(i).widget().hide()
    canvas.setGeometry(root.rect())
    canvas.show()


send = add(QPushButton("提交订单"), "提交订单")
send.clicked.connect(submit)
canvas = Canvas(root)
canvas.hide()
root.resize(480, 460)
root.show()
QTimer.singleShot(90000, app.quit)
sys.exit(app.exec())
