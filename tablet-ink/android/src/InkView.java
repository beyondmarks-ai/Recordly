package local.tab.chromeink;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Region;
import android.view.MotionEvent;
import android.view.View;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;

final class InkView extends View {
    private static final int ERASER_BUTTONS = MotionEvent.BUTTON_STYLUS_PRIMARY
            | MotionEvent.BUTTON_STYLUS_SECONDARY | MotionEvent.BUTTON_SECONDARY;

    private static final class Stroke {
        final Path shape = new Path();
        final Region visibleInk = new Region();
        final int color;
        final long id;
        boolean needsOutline;
        Stroke(int color, long id) { this.color = color; this.id = id; }
    }

    private final List<Stroke> strokes = new ArrayList<>();
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path eraserPath = new Path();
    private final Region canvasRegion = new Region();
    private final Region eraserRegion = new Region();
    private final Region intersection = new Region();
    private final float eraserRadius;
    private InkRelay relay;
    private Stroke current;
    private int color;
    private float width;
    private int activePointer = -1;
    private long nextStrokeId = 1;
    private boolean pressureSensitive;
    private boolean erasing;
    private boolean partialEraser;
    private float lastX;
    private float lastY;
    private float lastRadius;

    InkView(Context context) {
        super(context);
        eraserRadius = 12f * getResources().getDisplayMetrics().density;
    }

    void setRelay(InkRelay relay) {
        this.relay = relay;
        if (relay != null) relay.setViewport(getWidth(), getHeight());
    }

    @Override protected void onSizeChanged(int width, int height, int previousWidth, int previousHeight) {
        super.onSizeChanged(width, height, previousWidth, previousHeight);
        if (previousWidth > 0 && previousHeight > 0) clear();
        canvasRegion.set(0, 0, width, height);
        if (relay != null) relay.setViewport(width, height);
    }

    void setPen(int color, float width) {
        this.color = color;
        this.width = width;
    }

    void setPartialEraser(boolean partial) {
        finishStroke();
        partialEraser = partial;
    }

    void clear() {
        clear(0);
    }

    void clear(long requestId) {
        finishStroke();
        strokes.clear();
        if (relay != null) relay.clear(requestId);
        invalidate();
    }

    void finishStroke() {
        activePointer = -1;
        finishInkStroke();
    }

    private void finishInkStroke() {
        if (current != null) current.visibleInk.setPath(current.shape, canvasRegion);
        current = null;
    }

    @Override protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        for (Stroke stroke : strokes) {
            if (stroke.needsOutline) {
                stroke.shape.rewind();
                stroke.visibleInk.getBoundaryPath(stroke.shape);
                stroke.needsOutline = false;
            }
            paint.setColor(stroke.color);
            canvas.drawPath(stroke.shape, paint);
        }
    }

    @Override public boolean onTouchEvent(MotionEvent event) {
        int action = event.getActionMasked();
        int index = event.getActionIndex();
        if (action == MotionEvent.ACTION_DOWN) finishStroke();
        if (action == MotionEvent.ACTION_DOWN || action == MotionEvent.ACTION_POINTER_DOWN) {
            int tool = event.getToolType(index);
            boolean stylus = tool == MotionEvent.TOOL_TYPE_STYLUS || tool == MotionEvent.TOOL_TYPE_ERASER;
            if (activePointer == -1 && (stylus || tool == MotionEvent.TOOL_TYPE_MOUSE)) {
                if (stylus) requestUnbufferedDispatch(event);
                pressureSensitive = stylus;
                activePointer = event.getPointerId(index);
                beginTool(event.getX(index), event.getY(index), event.getPressure(index),
                        isErasing(event, index), event.getEventTime());
                postInvalidateOnAnimation();
            }
        } else if (action == MotionEvent.ACTION_MOVE && activePointer != -1) {
            int point = event.findPointerIndex(activePointer);
            if (point >= 0) {
                for (int i = 0; i < event.getHistorySize(); i++) {
                    updatePoint(event.getHistoricalX(point, i), event.getHistoricalY(point, i),
                            event.getHistoricalPressure(point, i), erasing, event.getHistoricalEventTime(i));
                }
                updatePoint(event.getX(point), event.getY(point), event.getPressure(point),
                        isErasing(event, point), event.getEventTime());
                postInvalidateOnAnimation();
            }
        } else if ((action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_POINTER_UP)
                && event.getPointerId(index) == activePointer) {
            updatePoint(event.getX(index), event.getY(index), event.getPressure(index), erasing, event.getEventTime());
            finishStroke();
            postInvalidateOnAnimation();
        } else if (action == MotionEvent.ACTION_CANCEL) {
            finishStroke();
        }
        return true;
    }

    @Override public boolean onGenericMotionEvent(MotionEvent event) {
        int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_BUTTON_PRESS || action == MotionEvent.ACTION_BUTTON_RELEASE) {
            int index = event.findPointerIndex(activePointer);
            if (index >= 0 && isErasing(event, index) != erasing) {
                updatePoint(event.getX(index), event.getY(index), event.getPressure(index),
                        isErasing(event, index), event.getEventTime());
                postInvalidateOnAnimation();
                return true;
            }
        }
        return super.onGenericMotionEvent(event);
    }

    private boolean isErasing(MotionEvent event, int index) {
        int tool = event.getToolType(index);
        return tool == MotionEvent.TOOL_TYPE_ERASER
                || (tool == MotionEvent.TOOL_TYPE_STYLUS && (event.getButtonState() & ERASER_BUTTONS) != 0);
    }

    private void beginTool(float x, float y, float pressure, boolean erase, long time) {
        finishInkStroke();
        erasing = erase;
        lastX = x;
        lastY = y;
        if (erase) {
            eraseAt(x, y, time, true);
            return;
        }
        lastRadius = radius(pressure);
        current = new Stroke(color, nextStrokeId++);
        current.shape.addCircle(x, y, lastRadius, Path.Direction.CW);
        strokes.add(current);
        if (relay != null) relay.start(x / getWidth(), y / getHeight(), lastRadius / getWidth(),
                color, current.id, time);
    }

    private void updatePoint(float x, float y, float pressure, boolean erase, long time) {
        if (erase != erasing) beginTool(x, y, pressure, erase, time);
        else if (erase) eraseAt(x, y, time, false);
        else append(x, y, pressure, time);
    }

    private void eraseAt(float x, float y, long time, boolean first) {
        x = Math.max(0, Math.min(getWidth(), x));
        y = Math.max(0, Math.min(getHeight(), y));
        if (first) {
            lastX = x;
            lastY = y;
        }
        if (!first && x == lastX && y == lastY) return;
        eraserPath.rewind();
        if (x != lastX || y != lastY) {
            join(eraserPath, x, y, eraserRadius, eraserRadius);
            eraserPath.addCircle(lastX, lastY, eraserRadius, Path.Direction.CW);
        }
        eraserPath.addCircle(x, y, eraserRadius, Path.Direction.CW);
        eraserRegion.setPath(eraserPath, canvasRegion);
        boolean areaChanged = false;
        for (Iterator<Stroke> iterator = strokes.iterator(); iterator.hasNext();) {
            Stroke stroke = iterator.next();
            if (stroke.visibleInk.quickReject(eraserRegion)) continue;
            if (!intersection.op(stroke.visibleInk, eraserRegion, Region.Op.INTERSECT)) continue;
            if (partialEraser) {
                areaChanged = true;
                if (!stroke.visibleInk.op(eraserRegion, Region.Op.DIFFERENCE)) iterator.remove();
                // Rebuild at most once per frame, even if several pen samples arrived together.
                else stroke.needsOutline = true;
            } else {
                iterator.remove();
                if (relay != null) relay.erase(stroke.id, time);
            }
        }
        if (areaChanged && relay != null) {
            relay.eraseArea(lastX / getWidth(), lastY / getHeight(), x / getWidth(), y / getHeight(),
                    eraserRadius / getWidth(), time);
        }
        lastX = x;
        lastY = y;
    }

    private float radius(float pressure) {
        float force = Math.max(0f, Math.min(1f, pressure));
        return width * 0.5f * (pressureSensitive ? 0.55f + 0.9f * force : 1f);
    }

    private void append(float x, float y, float pressure, long time) {
        float dx = x - lastX;
        float dy = y - lastY;
        float distance = (float) Math.hypot(dx, dy);
        if (distance < 0.25f) return;
        float r = (lastRadius + radius(pressure)) * 0.5f;
        join(current.shape, x, y, lastRadius, r);
        current.shape.addCircle(x, y, r, Path.Direction.CW);
        if (relay != null) relay.point(x / getWidth(), y / getHeight(), r / getWidth(), time);
        lastX = x;
        lastY = y;
        lastRadius = r;
    }

    private void join(Path shape, float x, float y, float fromRadius, float toRadius) {
        float dx = x - lastX;
        float dy = y - lastY;
        float distance = (float) Math.hypot(dx, dy);
        float nx = -dy / distance;
        float ny = dx / distance;
        shape.moveTo(lastX - nx * fromRadius, lastY - ny * fromRadius);
        shape.lineTo(x - nx * toRadius, y - ny * toRadius);
        shape.lineTo(x + nx * toRadius, y + ny * toRadius);
        shape.lineTo(lastX + nx * fromRadius, lastY + ny * fromRadius);
        shape.close();
    }
}
