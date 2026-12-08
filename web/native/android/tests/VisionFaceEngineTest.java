package app.fableshot.android.webpilot;

/** Generated NV21 only. Run as a JVM main without Android, Gradle or JUnit. */
public final class VisionFaceEngineTest {
    private static final int SIZE = 352;
    private static final int[] Y = {196, 82, 110, 39, 208, 146};
    private static final int[] V = {149, 215, 83, 128, 128, 64};
    private static final int[] U = {44, 99, 180, 128, 128, 76};

    private enum Scene { EMPTY, SHAFT, CROSS, GLARE, ELLIPSE, SIX, MISSING_BLUE,
        CONTACT, REVERSED, VERTICAL, TWO_TAILS, OCCLUDED, BRIGHT_PATCH, DIAGONAL, COVERED, MULTIPLE }

    private static int shaftEnd(int radius) { return 2 * (int)(.08 * radius); }

    private static int contactScene(int paper, int radius, Scene scene, double dx, double dy) {
        double along = scene == Scene.VERTICAL ? dy : scene == Scene.REVERSED ? -dx : dx;
        double across = scene == Scene.VERTICAL ? dx : dy;
        if (scene == Scene.DIAGONAL) {
            along = .8 * dx + .6 * dy;
            across = -.6 * dx + .8 * dy;
        }
        double center = 2 * (int)(.225 * radius) + 1;
        if (scene == Scene.COVERED) {
            along += shaftEnd(radius);
            center = 2 * (int)(.135 * radius) + 1;
            if (Math.abs(along-shaftEnd(radius)) < 2 &&
                Math.abs(across-center) < 5) return 2; // blue obstruction on red paper
        }
        if (Math.abs(across - center) >= Math.max(1.8, .009 * radius)) return paper;
        int end = shaftEnd(radius);
        if (Math.abs(along) < end) return 3;
        if (scene == Scene.OCCLUDED && along > end+2 && along < end+8) return 3;
        if (along < 0 || scene == Scene.TWO_TAILS) {
            double beyond = Math.abs(along) - end;
            if (beyond < 4) return 4;
            if (beyond < 8 && scene != Scene.BRIGHT_PATCH) return 5;
        }
        return paper;
    }
    private static VisionFaceEngine scene(int radius, Scene scene) {
        return scene(radius, scene, 0);
    }

    private static VisionFaceEngine scene(int radius, Scene scene, int rows) {
        int scale = radius > 170 ? 2 : 1, size = SIZE * scale;
        byte[] image = new byte[size * size * 3 / 2];
        for (int y = 0; y < size; y += 2) {
            for (int x = 0; x < size; x += 2) {
                double dx = x + 1 - 168*scale, dy = y + 1 - 180*scale;
                double r = Math.hypot(dx, scene == Scene.ELLIPSE ? 1.33 * dy : dy) / radius;
                int band = Math.min(4, (int)Math.floor(5*r));
                switch (scene) {
                    case CONTACT, REVERSED, VERTICAL, TWO_TAILS, OCCLUDED, BRIGHT_PATCH, DIAGONAL, COVERED ->
                        band = contactScene(band, radius, scene, dx, dy);
                    case MULTIPLE -> {
                        for (int row = 0; row < rows; row++) {
                            int rowY = (row / 2 == 0 ? 77 : row / 2 == 1 ? 129 : 149) * (row % 2 == 0 ? 1 : -1);
                            // Translate the same object onto this row, retaining the actual face color.
                            double relativeY = dy - rowY + 2 * (int)(.225 * radius) + 1;
                            band = contactScene(band, radius, row % 2 == 0 ? Scene.CONTACT : Scene.REVERSED, dx, relativeY);
                        }
                    }
                }
                if (scene == Scene.MISSING_BLUE && band == 2) band = 1;
                if (scene == Scene.GLARE && dx > 0 && Math.abs(dy) < .25*radius) band = 4;
                // Put the narrow dark strips entirely inside the red/blue face.
                if (scene == Scene.SHAFT || scene == Scene.CROSS) {
                    if (Math.abs(dy-.32*radius) < 1.8 && Math.abs(dx)<.19*radius) band = 3;
                    if (scene == Scene.CROSS && Math.abs(dx)<2 && Math.abs(dy-.32*radius)<.1*radius) band = 3;
                }
                if (scene == Scene.SIX && Math.abs(dx) < .1*radius) {
                    for (int row = 0; row < 3; row++) {
                        int offset = 2 * (int)Math.floor((.235 + row * .05) * radius / 2) + 1;
                        if (Math.abs(dy) == offset) band = 3;
                    }
                }
                int pos = y*size+x, uv = size*size+y/2*size+x;
                image[pos] = image[pos+1] = image[pos+size] = image[pos+size+1] = (byte)Y[band];
                image[uv] = (byte)V[band];
                image[uv+1] = (byte)U[band];
            }
        }
        return new VisionFaceEngine(image, size, size);
    }

    private static void check(boolean condition, String reason) {
        if (!condition) throw new AssertionError(reason);
    }

    public static void main(String[] args) {
        for (int radius : new int[]{102, 144}) {
            for (Scene scene : Scene.values()) {
                if (scene == Scene.DIAGONAL || scene == Scene.MULTIPLE) continue; // larger raster below
                VisionFaceEngine engine = scene(radius, scene);
                VisionFaceEngine.Face face = engine.register();
                if (scene == Scene.GLARE || scene == Scene.ELLIPSE || scene == Scene.MISSING_BLUE) {
                    check(face == null, "unexpected registration: " + scene);
                    continue;
                }
                check(face != null && face.uncertainty() > 0, "missing registration: " + scene);
                check(Math.abs(radius-face.radius()) < .03*radius, "wrong synthetic radius");
                var axes = engine.axes(face);
                int expected = switch (scene) {
                    case SIX -> 6;
                    case EMPTY, CROSS -> 0;
                    default -> 1;
                };
                check(axes.size() == expected, "ambiguous or missing axis: " + scene);
                if (scene == Scene.SHAFT) {
                    var axis = axes.get(0);
                    check(Math.abs(axis.y1()-axis.y2()) < 2 && Math.abs(axis.x2()-axis.x1()) > .3*radius,
                        "axis does not follow the generated strip");
                }
                boolean positive = scene == Scene.CONTACT || scene == Scene.REVERSED || scene == Scene.VERTICAL;
                for (var axis : axes) {
                    var contact = engine.contact(face, axis);
                    check((contact != null) == positive, "unexpected contact result: " + radius + " " + scene);
                    if (!positive) continue;
                    double along = scene == Scene.REVERSED ? -shaftEnd(radius) : shaftEnd(radius);
                    double across = 2 * (int)(.225 * radius) + 1;
                    double tx = 168 + (scene == Scene.VERTICAL ? across : along);
                    double ty = 180 + (scene == Scene.VERTICAL ? along : across);
                    check(Math.hypot(contact.x()-tx, contact.y()-ty) <= 2, "wrong visible termination: " + scene);
                    check(contact.padding() > face.uncertainty()*face.radius(), "missing localization padding");
                    for (int rotation : new int[]{0,90,180,270}) {
                        double[] h = face.originalToPaper(640, 480, rotation, 22, 38);
                        double[] p = VisionFaceEngine.original(contact.x(), contact.y(), 640, 480, rotation, 22, 38);
                        check(Math.abs((h[0]*p[0]+h[1]*p[1]+h[2]) - (tx-face.x())) <= 2, "contact transform x");
                        check(Math.abs((h[3]*p[0]+h[4]*p[1]+h[5]) - (ty-face.y())) <= 2, "contact transform y");
                    }
                }
                for (int rotation : new int[]{0,90,180,270}) {
                    double[] h = face.originalToPaper(640, 480, rotation, 22, 38);
                    double x = face.x() + .3*face.radius(), y = face.y() - .2*face.radius();
                    double[] p = VisionFaceEngine.original(x, y, 640, 480, rotation, 22, 38);
                    check(Math.abs((h[0]*p[0]+h[1]*p[1]+h[2])/h[8]-.3)<1e-9, "rotation x");
                    check(Math.abs((h[3]*p[0]+h[4]*p[1]+h[5])/h[8]+.2)<1e-9, "rotation y");
                }
            }
        }
        VisionFaceEngine engine = scene(288, Scene.DIAGONAL);
        var face = engine.register();
        check(face != null, "large diagonal face");
        var axes = engine.axes(face);
        check(axes.size() == 1, "large diagonal axis");
        var contact = engine.contact(face, axes.get(0));
        double along = shaftEnd(288), across = 2 * (int)(.225 * 288) + 1;
        check(contact != null && Math.hypot(contact.x() - (336 + .8*along - .6*across),
            contact.y() - (360 + .6*along + .8*across)) <= 3, "large diagonal termination");
        for (int rows = 1; rows <= 6; rows++) {
            var group = scene(288, Scene.MULTIPLE, rows);
            var registered = group.register();
            check(registered != null, "group registration");
            var shafts = group.axes(registered);
            check(shafts.size() == rows, "group axes: " + rows);
            for (var shaft : shafts) {
                var entry = group.contact(registered, shaft);
                check(entry != null, "missing group contact: " + rows);
                double expectedX = 336 + (entry.y() > 360 ? along : -along);
                check(Math.abs(entry.x()-expectedX) <= 2, "wrong group direction");
            }
        }
        System.out.println("VisionFaceEngine synthetic checks passed");
    }
}
