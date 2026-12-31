import java.awt.Color;
import java.awt.Dimension;
import java.awt.EventQueue;
import java.awt.Window;
import java.awt.event.MouseAdapter;
import java.awt.event.MouseEvent;
import java.lang.foreign.Arena;
import java.lang.foreign.FunctionDescriptor;
import java.lang.foreign.Linker;
import java.lang.foreign.MemorySegment;
import java.lang.foreign.SymbolLookup;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import javax.swing.JButton;
import javax.swing.JDialog;
import javax.swing.JFrame;
import javax.swing.JPanel;
import javax.swing.RootPaneContainer;

import static java.lang.foreign.ValueLayout.ADDRESS;
import static java.lang.foreign.ValueLayout.JAVA_INT;

// Offline Windows x64 test fixture. Never start AWT on the input desktop.
public final class SwingForm {
    private static boolean isolated() throws Throwable {
        try (var arena = Arena.ofConfined()) {
            var system = Path.of(System.getenv("SystemRoot"), "System32");
            var kernel = SymbolLookup.libraryLookup(system.resolve("kernel32.dll"), arena);
            var user = SymbolLookup.libraryLookup(system.resolve("user32.dll"), arena);
            var linker = Linker.nativeLinker();
            var tid = linker.downcallHandle(kernel.findOrThrow("GetCurrentThreadId"),
                    FunctionDescriptor.of(JAVA_INT));
            var desktop = linker.downcallHandle(user.findOrThrow("GetThreadDesktop"),
                    FunctionDescriptor.of(ADDRESS, JAVA_INT));
            var query = FunctionDescriptor.of(JAVA_INT, ADDRESS, JAVA_INT, ADDRESS, JAVA_INT, ADDRESS);
            var info = linker.downcallHandle(user.findOrThrow("GetUserObjectInformationW"), query);
            var job = linker.downcallHandle(kernel.findOrThrow("QueryInformationJobObject"), query);
            var desk = (MemorySegment) desktop.invokeExact((int) tid.invokeExact());
            var text = arena.allocate(256, 2);
            var value = arena.allocate(JAVA_INT);
            var size = arena.allocate(JAVA_INT);
            return !desk.equals(MemorySegment.NULL)
                && (int) info.invokeExact(desk, 2, text, 256, size) != 0
                && text.getString(0, StandardCharsets.UTF_16LE).matches("QuietControl-[0-9a-f]{32}")
                && (int) info.invokeExact(desk, 6, value, 4, size) != 0
                && value.get(JAVA_INT, 0) == 0
                && (int) job.invokeExact(MemorySegment.NULL, 4, value, 4, size) != 0
                && value.get(JAVA_INT, 0) == 223;
        }
    }

    private static String ownClass(String title, long pid) throws Throwable {
        try (var arena = Arena.ofConfined()) {
            var system = Path.of(System.getenv("SystemRoot"), "System32");
            var user = SymbolLookup.libraryLookup(system.resolve("user32.dll"), arena);
            var linker = Linker.nativeLinker();
            var find = linker.downcallHandle(user.findOrThrow("FindWindowW"),
                    FunctionDescriptor.of(ADDRESS, ADDRESS, ADDRESS));
            var owner = linker.downcallHandle(user.findOrThrow("GetWindowThreadProcessId"),
                    FunctionDescriptor.of(JAVA_INT, ADDRESS, ADDRESS));
            var className = linker.downcallHandle(user.findOrThrow("GetClassNameW"),
                    FunctionDescriptor.of(JAVA_INT, ADDRESS, ADDRESS, JAVA_INT));
            var title16 = arena.allocateFrom(title, StandardCharsets.UTF_16LE);
            var handle = (MemorySegment) find.invokeExact(MemorySegment.NULL, title16);
            var text = arena.allocate(256, 2);
            var value = arena.allocate(JAVA_INT);
            if (handle.equals(MemorySegment.NULL) || (int) owner.invokeExact(handle, value) == 0
                || value.get(JAVA_INT, 0) != pid || (int) className.invokeExact(handle, text, 128) == 0) {
                throw new IllegalStateException("Invalid frame");
            }
            return text.getString(0, StandardCharsets.UTF_16LE);
        }
    }

    public static void main(String[] args) throws Throwable {
        if (!isolated()) return;
        var pid = ProcessHandle.current().pid();
        var dir = Path.of(System.getProperty("jpackage.app-path")).getParent();
        var title = "QC Swing " + pid;
        boolean dialog = Files.exists(dir.resolve("test-dialog"));
        EventQueue.invokeLater(() -> {
            Window frame = dialog ? new JDialog((java.awt.Frame) null, title) : new JFrame(title);
            var panel = new JPanel(null);
            // Listen only on our own components, independent of the MCP reply.
            var observe = new MouseAdapter() {
                void write(MouseEvent e) {
                    try {
                        Files.writeString(dir.resolve("gesture.txt"),
                            e.getComponent().getClass().getName() + " " + e.getID() + "\n",
                            StandardOpenOption.CREATE, StandardOpenOption.APPEND);
                    } catch (java.io.IOException err) {
                        throw new java.io.UncheckedIOException(err);
                    }
                }
                public void mousePressed(MouseEvent e) { write(e); }
                public void mouseReleased(MouseEvent e) { write(e); }
                public void mouseClicked(MouseEvent e) { write(e); }
                public void mouseDragged(MouseEvent e) { write(e); }
            };
            frame.addMouseListener(observe);
            frame.addMouseMotionListener(observe);
            panel.addMouseListener(observe);
            panel.addMouseMotionListener(observe);
            panel.setPreferredSize(new Dimension(480, 300));
            panel.setBackground(new Color(248, 250, 252));
            for (int side = 0; side < 2; side++) {
                var label = side == 0 ? "LEFT" : "RIGHT";
                var button = new JButton(label);
                button.addMouseListener(observe);
                button.addMouseMotionListener(observe);
                button.setOpaque(true);
                button.setBorderPainted(false);
                button.setFocusPainted(false);
                button.setRolloverEnabled(false);
                button.setBackground(side == 0 ? new Color(24, 101, 199) : new Color(217, 77, 55));
                button.setForeground(Color.WHITE);
                button.setBounds(32 + 224 * side, 48, 192, 204);
                button.addActionListener(event -> {
                    try {
                        Files.writeString(dir.resolve("receipt.txt"), pid + ":" + label + "\n",
                            StandardOpenOption.CREATE, StandardOpenOption.APPEND);
                    } catch (java.io.IOException e) {
                        throw new java.io.UncheckedIOException(e);
                    }
                    button.setBackground(new Color(28, 153, 96));
                });
                panel.add(button);
            }
            ((RootPaneContainer) frame).setContentPane(panel);
            frame.pack();
            frame.setVisible(true);
            try {
                var stage = dir.resolve(pid + ".stage");
                Files.writeString(stage, ownClass(title, pid), StandardOpenOption.CREATE_NEW);
                Files.move(stage, dir.resolve(pid + ".ready"), StandardCopyOption.ATOMIC_MOVE);
            } catch (Throwable e) {
                throw new RuntimeException(e);
            }
        });
    }
}
