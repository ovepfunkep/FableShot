package app.fableshot.android.webpilot;

import java.util.Arrays;

public final class Cam05RasterTest {
    public static void main(String[] args) {
        int[] rotations = {0, 90, 180, 270};
        double[][] expected = {{20.5, 30.5}, {30.5, 459.5}, {619.5, 449.5}, {609.5, 20.5}};
        double[] h = {.025, .02, -1, .01, .03, -.8, .001, -.003, 1};
        for (int i = 0; i < rotations.length; i++) {
            Cam05Raster.Geometry geometry = new Cam05Raster.Geometry(640, 480, rotations[i], 20, 30);
            assertPoint(geometry.sensorEdge(0, 0), expected[i]);
            assertPoint(project(geometry.originalToPaper(h), geometry.sensorEdge(13.25, 4.5)),
                project(h, new double[]{13.25, 4.5}));
        }
        assertPoint(new Cam05Raster.Geometry(640, 480, 0, 0, 0).sensorEdge(0, 0), new double[]{.5, .5});

        int width = 32, height = 34, area = width * height;
        byte[] nv21 = new byte[area * 3 / 2];
        Arrays.fill(nv21, 0, area, (byte) 16);
        Arrays.fill(nv21, area, nv21.length, (byte) 128);
        nv21[width - 1] = (byte) 235;
        nv21[1] = 0;
        nv21[2] = (byte)255;
        nv21[2 * width] = (byte) 81; // BT.601 red.
        nv21[area + width] = (byte) 240;
        nv21[area + width + 1] = (byte) 90;
        var packed = Cam05Raster.fromNv21(nv21, width, height, 3 * width);
        var strided = Cam05Raster.fromNv21(nv21, width, height, 3 * width + 16);
        check(packed.bgr().isDirect() && strided.bgr().position() == 0);
        check(packed.argb()[0] == 0xff000000 && packed.argb()[width - 1] == 0xffffffff);
        check(packed.argb()[1] == 0xff000000 && packed.argb()[2] == 0xffffffff);
        String digest = Cam05Raster.bgrSha256(packed.bgr(), width, height, packed.rowStride());
        check(digest.matches("[0-9a-f]{64}"));
        strided.bgr().put(width * 3, (byte) 99);
        check(digest.equals(Cam05Raster.bgrSha256(strided.bgr(), width, height, strided.rowStride())));
        check(packed.bgr().position() == 0 && strided.bgr().position() == 0);
        check(packed.argb()[2 * width] == 0xffff0000);
        check(Arrays.equals(packed.argb(), strided.argb()));
        for (int y = 0; y < height; y++) {
            for (int x = 0; x < 3 * width; x++) {
                check(packed.bgr().get(y * packed.rowStride() + x) == strided.bgr().get(y * strided.rowStride() + x));
            }
        }
        int red = 2 * strided.rowStride();
        check(strided.bgr().get(red) == 0 && strided.bgr().get(red + 1) == 0 && (strided.bgr().get(red + 2) & 255) == 255);
        System.out.println("CAM-05 raster checks passed");
    }

    private static double[] project(double[] h, double[] p) {
        double x = p[0], y = p[1], w = h[6]*x + h[7]*y + h[8];
        return new double[]{(h[0]*x + h[1]*y + h[2])/w, (h[3]*x + h[4]*y + h[5])/w};
    }
    private static void assertPoint(double[] actual, double[] expected) {
        check(Math.abs(actual[0] - expected[0]) < 1e-10 && Math.abs(actual[1] - expected[1]) < 1e-10);
    }
    private static void check(boolean passed) {
        if (!passed) throw new AssertionError("CAM-05 raster invariant failed");
    }
}
