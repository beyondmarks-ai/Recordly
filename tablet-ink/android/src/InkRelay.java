package local.tab.chromeink;

import android.os.SystemClock;
import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.function.LongConsumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class InkRelay {
    private static final int PORT = 18767;
    private static final Pattern CLEAR = Pattern.compile("\\[5,([1-9][0-9]{0,15})\\]");
    private static final class Sample {
        final String event;
        final long time;
        Sample(String event, long time) { this.event = event; this.time = time; }
    }
    private final List<Sample> history = new ArrayList<>();
    private final Thread worker;
    private final LongConsumer onClear;
    private boolean closed;
    private int revision;
    private long clearTime;
    private long clearRequestId;
    private String viewport;
    private Socket connection;

    InkRelay(LongConsumer onClear) {
        this.onClear = onClear;
        worker = new Thread(this::run, "Chrome Ink USB relay");
        worker.start();
    }

    synchronized void start(float x, float y, float radius, int color, long strokeId, long time) {
        append("[0," + x + "," + y + "," + radius + "," + (color & 0xffffff) + "," + strokeId + "]", time);
    }

    synchronized void point(float x, float y, float radius, long time) {
        append("[1," + x + "," + y + "," + radius + "]", time);
    }

    synchronized void erase(long strokeId, long time) {
        append("[6," + strokeId + "]", time);
    }

    synchronized void eraseArea(float fromX, float fromY, float x, float y, float radius, long time) {
        append("[7," + fromX + "," + fromY + "," + x + "," + y + "," + radius + "]", time);
    }

    private void append(String instruction, long time) {
        history.add(new Sample(instruction, time));
        notifyAll();
    }

    synchronized void clear() {
        clear(0);
    }

    synchronized void clear(long requestId) {
        history.clear();
        clearTime = SystemClock.uptimeMillis();
        if (requestId != 0) clearRequestId = requestId;
        revision++;
        notifyAll();
    }

    synchronized void setViewport(int width, int height) {
        if (width == 0 || height == 0) return;
        String next = "[3," + width + "," + height + "]";
        if (next.equals(viewport)) return;
        viewport = next;
        clear();
    }

    synchronized void close() {
        closed = true;
        worker.interrupt();
        if (connection != null) {
            try { connection.close(); } catch (IOException ignored) { }
        }
    }

    private void run() {
        while (!Thread.currentThread().isInterrupted()) {
            try (Socket socket = new Socket()) {
                synchronized (this) {
                    if (closed) return;
                    connection = socket;
                }
                socket.connect(new InetSocketAddress("127.0.0.1", PORT), 500);
                socket.setTcpNoDelay(true);
                Thread reader = new Thread(() -> readCommands(socket), "Recordly pen commands");
                reader.start();
                transfer(socket, new BufferedWriter(new OutputStreamWriter(socket.getOutputStream(), StandardCharsets.UTF_8)));
            } catch (IOException e) {
                try { Thread.sleep(750); } catch (InterruptedException stop) { return; }
            } catch (InterruptedException stop) {
                return;
            } finally {
                synchronized (this) { connection = null; }
            }
        }
    }

    private void readCommands(Socket socket) {
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                Matcher command = CLEAR.matcher(line);
                if (command.matches()) onClear.accept(Long.parseLong(command.group(1)));
            }
        } catch (IOException ignored) {
        } finally {
            synchronized (this) { notifyAll(); }
        }
    }

    private void transfer(Socket socket, BufferedWriter writer) throws IOException, InterruptedException {
        int sent = 0;
        int previous = -1;
        long acknowledged = 0;
        while (true) {
            boolean reset;
            boolean replay;
            String dimensions;
            long clearedAt;
            long requestId;
            List<Sample> updates;
            synchronized (this) {
                if (!closed && previous == revision && sent == history.size()) wait(2000);
                if (closed) return;
                if (socket.isClosed()) throw new IOException("Recordly disconnected");
                replay = previous == -1;
                reset = previous != revision;
                if (reset) {
                    previous = revision;
                    sent = 0;
                }
                dimensions = viewport;
                clearedAt = clearTime;
                requestId = clearRequestId;
                updates = new ArrayList<>(history.subList(sent, history.size()));
                sent += updates.size();
            }
            long sentAt = SystemClock.uptimeMillis();
            if (reset) {
                writeSample(writer, new Sample("[2]", clearedAt), sentAt, replay);
                if (dimensions != null) {
                    writer.write(dimensions);
                    writer.newLine();
                }
            }
            if (requestId != acknowledged) {
                writer.write("[5," + requestId + "]");
                writer.newLine();
                acknowledged = requestId;
            }
            for (Sample update : updates) writeSample(writer, update, sentAt, replay);
            if (!reset && updates.isEmpty()) writer.newLine();
            writer.flush();
        }
    }

    private static void writeSample(BufferedWriter writer, Sample sample, long sentAt, boolean replay) throws IOException {
        if (replay) {
            writer.write(sample.event);
        } else {
            long age = Math.min(1000, Math.max(0, sentAt - sample.time));
            writer.write("[4," + age + "," + sample.event + "]");
        }
        writer.newLine();
    }
}
