"""Deterministic CAM-03 development images. Paper and foreground render separately."""

import hashlib
import json

from benchmark02 import write_new_file
from core import DIAMETER_MM, PROFILE, SCHEMA_VERSION, project, score


# Each stroke has a paper-plane contact, image-plane tail, width, material and fin.
# Contact visibility is specified by the scene, never inferred from a detector.
DEV = {
    "oblique-clipped": (
        3301, (675, 336, 351, 267, .12, -.10), ("neighbor", "damage", "soft_fin"),
        (((-.10, -.11), (403, 32), 5, "dark", "violet"),
         ((.07, .03), (954, 215), 4, "gold", "green"),
         ((-.26, .21), (276, 478), 6, "dark", None),
         ((.19, -.04), (871, 65), 4, "steel", "pale"))),
    "interrupted": (
        3302, (518, 363, 321, 259, .07, -.11), ("occluder",),
        (((.25, .20), (213, 192), 6, "dark", "green"),)),
    "near-parallel": (
        3303, (501, 352, 339, 276, -.08, .08), (),
        (((.35, -.08), (261, 257), 3, "dark", "pale"),
         ((.36, -.036), (263, 270), 4, "gold", "green"))),
    "cross-converge": (
        3304, (514, 346, 317, 258, .09, .09), ("damage",),
        (((.22, -.04), (199, 516), 5, "dark", "violet"),
         ((-.27, -.12), (817, 452), 6, "gold", "green"),
         ((.25, .04), (787, 129), 4, "steel", None))),
    "dark-over-black": (
        3305, (510, 355, 331, 273, .05, -.13), (),
        (((.70, .12), (722, 508), 4, "black", "pale"),)),
    "bare-off-center-resized": (
        3306, (493, 362, 313, 262, -.083, .105), ("resize",),
        (((-.43, .43), (143, 326), 5, "gold", None),
         ((.29, -.48), (688, 54), 5, "dark", None))),
    "hidden-contact": (
        3307, (506, 361, 326, 252, .06, -.08), ("hidden", "soft_fin"),
        (((-.06, .12), (233, 178), 5, "dark", "violet"),
         ((.36, .12), (795, 526), 6, "steel", "pale"))),
    "holes-pins-shadows": (
        3308, (496, 356, 332, 264, .08, .06), ("damage", "paper_clutter"), ()),
    "no-target": (3309, (512, 363, 329, 269, 0, 0), ("blank", "paper_clutter"), ()),
    "nocks-and-crossing": (
        3310, (491, 353, 323, 260, .08, -.04), ("nocks", "partial_nock", "soft_fin"),
        (((.19, -.04), (177, 506), 7, "dark", "violet"),
         ((-.25, .02), (838, 547), 6, "gold", "green"),
         ((-.43, -.29), (806, 196), 4, "steel", None))),
    "nocks-and-paper-border": (
        3311, (505, 358, 329, 269, .03, -.08), ("nocks", "edges", "paper_clutter"),
        (((-.26, .24), (129, 128), 6, "black", "green"),
         ((.09, -.35), (826, 646), 5, "steel", "pale"))),
    "paper-border-control": (
        3312, (505, 358, 329, 269, .03, -.08), ("edges", "paper_clutter"), ()),
}


CAM05_DEV = {
    "line-cutter": (
        5501, (505, 344, 335, 274, .055, -.065), ("nocks",),
        (((.115, 0), (913, 622), 5, "dark", "violet"),
         ((-.21, .29), (766, 117), 4, "steel", "pale"))),
    "false-alignment": (
        5502, (500, 356, 318, 270, -.075, .06), ("nocks", "decoy", "damage"),
        (((.42, -.14), (880, 165), 6, "dark", "green"),)),
    "covered-ends": (
        5503, (501, 353, 330, 263, .075, -.045), ("nocks", "all_hidden", "paper_clutter"),
        (((.18, -.03), (881, 156), 6, "steel", "pale"),
         ((-.38, .11), (169, 559), 5, "dark", "violet"))),
}

CAM05_HELD_OUT = {
    "blur-boundaries": (
        5591, (520, 353, 306, 263, -.12, .09), ("nocks", "blur", "soft_fin"),
        (((.19, -.19), (852, 554), 6, "steel", "pale"),
         ((-.61, .24), (236, 111), 5, "dark", "green"))),
    "split-layer": (
        5592, (498, 351, 330, 254, .075, .11), ("nocks", "damage", "hidden", "decoy"),
        (((.03, .15), (793, 484), 5, "dark", "violet"),
         ((-.40, -.28), (782, 187), 6, "gold", "green"),
         ((.49, .15), (204, 571), 4, "steel", None))),
    "parallel-and-outer": (
        5593, (501, 358, 320, 280, -.035, -.095), ("nocks", "edges"),
        (((.944, .19), (861, 632), 6, "black", "violet"),
         ((.916, .237), (840, 645), 6, "dark", "green"))),
    "empty-creased": (5594, (516, 356, 328, 267, .095, .03), ("edges", "damage", "paper_clutter", "blur"), ()),
}

CAM06_DEV = {
    "crossing": (6601, (502, 347, 327, 263, .07, -.06), ("nocks", "damage"),
        (((.19, -.12), (177, 530), 6, "dark", "violet"),
         ((-.26, -.18), (815, 482), 5, "gold", "green"),
         ((.47, .12), (715, 108), 5, "steel", "pale"))),
    "foreground-fin": (6602, (505, 353, 325, 264, -.07, .065), ("nocks", "long_fin", "soft_fin"),
        (((-.23, -.22), (790, 594), 5, "black", "violet"),
         ((.20, .04), (394, 447), 6, "gold", "pale"))),
    "occluded": (6603, (501, 349, 343, 268, .06, -.07), ("nocks", "occluder", "hidden"),
        (((.20, -.04), (845, 120), 6, "black", "green"),
         ((-.42, .24), (148, 512), 6, "steel", "pale"))),
    "aligned-hole": (6604, (507, 363, 328, 267, .07, -.06), ("nocks", "damage", "decoy"),
        (((.19, .02), (817, 602), 5, "dark", "green"),)),
    "split-paper": (6605, (510, 355, 331, 270, -.055, .065), ("nocks", "paper_seam"),
        (((.157, .025), (889, 473), 6, "dark", "pale"),)),
}

CAM06_HELD_OUT = {
    "thin-parallel": (6691, (506, 361, 328, 272, -.035, .08), ("nocks", "blur", "edges"),
        (((.59, -.18), (258, 246), 4, "black", "violet"),
         ((.57, -.108), (254, 271), 5, "gold", "green"))),
    "crop-and-overlap": (6692, (503, 351, 330, 251, .065, .10), ("nocks", "long_fin", "hidden", "occluder"),
        (((.22, .09), (865, 436), 6, "dark", "violet"),
         ((-.41, .02), (1024, 674), 6, "steel", "pale"),
         ((-.56, -.38), (112, 90), 5, "gold", "green"))),
    "creased-edge": (6693, (521, 342, 325, 270, -.062, .069), ("nocks", "blur", "edges", "paper_clutter"),
        (((-.81, .38), (83, 653), 5, "dark", "green"),
         ((.18, -.03), (881, 111), 5, "black", "violet"))),
    "empty": (6694, (519, 349, 327, 264, .078, .04), ("damage", "edges", "paper_clutter"), ()),
}

CAM07_DEV = {
    "soft-vanes": (7701, (477, 344, 318, 261, .09, -.07), ("nocks", "long_fin", "soft_fin", "damage"),
        (((-.33, .24), (160, 652), 7, "steel", "pale"),
         ((.07, -.25), (861, 592), 5, "black", "violet"))),
    "shadow-control": (7702, (511, 365, 320, 253, -.045, .07), ("edges", "paper_clutter", "shadow_stripe"), ()),
}

CAM07_HELD_OUT = {
    "brown-through-crossing": (7791, (484, 362, 338, 254, .09, -.10),
        ("nocks", "damage", "shadow_stripe", "occluder", "hidden"),
        (((.12, .29), (134, 637), 5, "gold", "violet"),
         ((-.27, -.12), (809, 547), 7, "black", "pale"),
         ((.34, -.31), (869, 191), 4, "steel", "green"))),
    "cropped-neighbors": (7792, (506, 361, 339, 244, -.04, .11), ("blur", "edges", "shadow_stripe"),
        (((-.31, -.34), (219, -26), 5, "dark", None),
         ((-.38, -.17), (160, 28), 5, "gold", None))),
    "torn-paper-control": (7793, (501, 343, 332, 267, .066, -.07),
        ("edges", "damage", "shadow_stripe", "paper_clutter"), ()),
}


PAIR_CONTACTS = (
    ((-.41, .15), (-.88, 1.24, .60), 6, "dark", "violet"),
    ((.26, -.12), (1.14, -.86, .72), 5, "gold", "green"),
)
PAIR_VIEWS = {
    "pair-oblique": (5511, (515, 353, 308, 257, .13, -.09), (190, -108, .085)),
    "pair-opposite": (5512, (485, 368, 341, 260, -.10, .12), (-130, -95, .15)),
    "pair-shifted": (5513, (518, 351, 306, 255, .115, -.082), (187, -107, .09)),
}
SCAN_CONTACTS = (
    ((-.45, .29), (-.88, 1.24, .60), 6, "dark", "violet"),
    ((.26, -.12), (1.14, -.86, .72), 5, "gold", "green"),
)
MARKER_LANDMARKS = ((-.72, -.64), (.75, -.64), (.75, .65), (-.72, .65))
CHECK_LANDMARKS = ((-.55, -.29), (.43, -.35), (.38, .45), (-.26, .56))

LINE_CONTACTS = (
    ((-.29, -.17), (.35, .29, 1.15)),
    ((.26, -.12), (-.21, .22, 1.20)),
)
LINE_CAMERAS = ((2.20, -.75, 4.0), (-1.90, -1.60, 3.9), (-.25, 2.15, 4.2), (1.7, 1.9, 4.1))


def project_line_fixture(contacts=LINE_CONTACTS, cameras=LINE_CAMERAS, *, measurement_noise_px=0.,
                         marker_noise_px=0.):
    """Project the middle of physical 3D shafts through separate pinhole cameras."""
    import numpy as np

    rng = np.random.default_rng(10397)
    intrinsic = np.array([[1150., 0, 480.], [0, 1150., 400.], [0, 0, 1.]])
    views = []
    for location in cameras:
        eye = np.array(location, dtype=float)
        forward = -eye / np.linalg.norm(eye)
        horizontal = np.cross(forward, [0., 1., 0.])
        horizontal /= np.linalg.norm(horizontal)
        rotation = np.vstack((horizontal, np.cross(horizontal, forward), forward))
        camera = intrinsic @ np.column_stack((rotation, -(rotation @ eye)))
        plane_to_image = camera[:, [0, 1, 3]]
        segments = []
        for contact, extrusion in contacts:
            stem = np.r_[contact, 0.] + np.array([.27, .88])[:, None] * np.asarray(extrusion)
            image = np.column_stack((stem, np.ones(2))) @ camera.T
            image = image[:, :2] / image[:, 2, None]
            segments.append(image + rng.uniform(-measurement_noise_px, measurement_noise_px, (2, 2)))
        marks = np.array([project(plane_to_image, p) for p in MARKER_LANDMARKS])
        marks += rng.uniform(-marker_noise_px, marker_noise_px, marks.shape)
        views.append({
            "size": (960, 800), "plane_to_image": plane_to_image, "segments": segments,
            "marker": {"image_original_px": marks.tolist(), "target_normalized": MARKER_LANDMARKS,
                       "coplanar_verified": True},
            "check_image_original_px": [project(plane_to_image, p) for p in CHECK_LANDMARKS],
        })
    return views


def generate_line_views(directory):
    import cv2 as cv
    import numpy as np

    directory.mkdir(parents=True, exist_ok=True)
    if any(directory.iterdir()):
        raise ValueError("Use an empty directory for CAM10 fixtures")
    paper = np.full((681, 681, 3), (105, 117, 128), np.uint8)
    colors = [(230, 234, 237), (41, 39, 42), (187, 127, 35), (46, 56, 205), (47, 199, 231)]
    for index, color in enumerate(colors):
        cv.circle(paper, (340, 340), 320 - index * 64, color, -1, cv.LINE_AA)
    for index in range(1, 10, 2):
        cv.circle(paper, (340, 340), index * 32, (67, 68, 72), 1, cv.LINE_AA)
    raster_to_plane = np.array([[1/320, 0, -340/320], [0, 1/320, -340/320], [0, 0, 1.]])
    views = []
    for index, view in enumerate(project_line_fixture(marker_noise_px=.55), 1):
        image = cv.warpPerspective(paper, view["plane_to_image"] @ raster_to_plane, view["size"],
                                   borderValue=(105, 117, 128))
        for segment in view["segments"]:
            a, b = np.rint(segment).astype(int)
            cv.line(image, tuple(a), tuple(b), (36, 34, 30), 7, cv.LINE_AA)
        name = f"cam10-view-{index}.png"
        ok, png = cv.imencode(".png", image)
        if not ok:
            raise ValueError("Cannot encode synthetic PNG")
        write_new_file(directory / name, png.tobytes())
        views.append({"id": f"view-{index}", "media_path": name, "marker": view["marker"],
                      "check_image_original_px": view["check_image_original_px"]})
    manifest = {"physical_series_id": "cam10-fixture", "same_series_verified": True,
                "independent_viewpoints_verified": True, "synthetic": True,
                "check_target_normalized": CHECK_LANDMARKS, "check_uncertainty_normalized": .002, "views": views}
    path = directory / "cam10-views.json"
    write_new_file(path, (json.dumps(manifest, indent=2) + "\n").encode())
    write_new_file(directory / "cam10-line-truth.json",
                   (json.dumps({"positions_normalized": [p for p, _ in LINE_CONTACTS],
                                "contact_visibility": "all_hidden"}, indent=2) + "\n").encode())
    return path


def generate_scan_replay(directory):
    """Same physical synthetic 3-D scene across cameras. Keep world truth outside inference input."""
    manifest_path = generate_line_views(directory)
    legacy = json.loads(manifest_path.read_text(encoding="utf-8"))
    context = {"sessionId": "projection-session", "targetId": "printed-face-a", "registrationVersion": "marker-v1",
               "algorithm": "cam10", "sameSeriesVerified": True, "synthetic": True, "shaftMm": 6}
    frames = [{"frameId": view["id"], "timestamp": 250 * index, "media": view["media_path"],
               "rectifiedIntrinsics": [[1150, 0, 480], [0, 1150, 400], [0, 0, 1]],
               "marker": view["marker"], "registrationChecks": {"image": view["check_image_original_px"],
               "paper": legacy["check_target_normalized"], "uncertainty": legacy["check_uncertainty_normalized"]}}
              for index, view in enumerate(legacy["views"])]
    path = directory / "capture-replay.json"
    write_new_file(path, (json.dumps({"schemaVersion": 1, "context": context, "frames": frames}, indent=2)+"\n").encode())
    return path


def paired_case(name, contacts=PAIR_CONTACTS):
    seed, geometry, depth = PAIR_VIEWS[name]
    cx, cy, rx, ry, p, q = geometry
    camera = [[rx + cx*p, 26 + cx*q, depth[0], cx],
              [32 + cy*p, ry + cy*q, depth[1], cy], [p, q, depth[2], 1]]
    arrows = []
    for contact, tail, width, material, fin in contacts:
        x, y, w = [sum(a*b for a, b in zip(row, (*tail, 1))) for row in camera]
        arrows.append((contact, (x/w, y/w), width, material, fin))
    return seed, geometry, ("nocks",), tuple(arrows)


def render(name, suite="cam03"):
    import cv2 as cv
    import numpy as np

    if suite == "cam09" and name in PAIR_VIEWS:
        seed, geometry, flags, arrows = paired_case(name, SCAN_CONTACTS)
        flags += ("hidden",) if name == "pair-oblique" else ()
        case = seed, geometry, flags, arrows
    elif suite == "cam05" and name in PAIR_VIEWS:
        case = paired_case(name)
    elif suite == "cam05":
        case = (CAM05_DEV | CAM05_HELD_OUT)[name]
    elif suite == "cam06":
        case = (CAM06_DEV | CAM06_HELD_OUT)[name]
    elif suite == "cam07":
        case = (CAM07_DEV | CAM07_HELD_OUT)[name]
    else:
        case = DEV[name]
    seed, (cx, cy, rx, ry, p, q), flags, arrows = case
    # Different projections of one physical face share its paper defects.
    rng = np.random.default_rng(5509 if suite == "cam09" and name in PAIR_VIEWS else seed)
    size = (1000, 720)
    background = (107, 114, 125)
    image = np.full((size[1], size[0], 3), background, np.uint8)
    palette = [(230, 234, 237), (41, 39, 42), (187, 127, 35), (46, 56, 205), (47, 199, 231)]
    matrix = np.array([[rx + cx*p, 26 + cx*q, cx], [32 + cy*p, ry + cy*q, cy], [p, q, 1]])
    to_plane = np.array([[1 / 280, 0, -298 / 280], [0, 1 / 280, -298 / 280], [0, 0, 1]])

    def pixels(vector):
        return tuple(np.rint(vector).astype(int))

    def face(mapping, damaged):
        paper = np.full((597, 597, 3), background, np.uint8)
        mask = np.zeros(paper.shape[:2], np.uint8)
        cv.circle(mask, (298, 298), 280, 255, -1, cv.LINE_AA)
        for i, color in enumerate(palette):
            cv.circle(paper, (298, 298), round(280 * (1 - .2*i)), color, -1, cv.LINE_AA)
        for i in range(1, 10, 2):
            cv.circle(paper, (298, 298), i * 28, (56, 56, 58), 1, cv.LINE_AA)
        if damaged:
            tear = np.array([[276, 264], [294, 254], [313, 265], [316, 289], [342, 286], [350, 308],
                             [328, 326], [307, 319], [294, 339], [264, 321], [270, 297], [256, 279]])
            cv.fillPoly(paper, [tear.astype(np.int32)], (160, 177, 182), cv.LINE_AA)
        for i in range(210 if damaged else 55):
            x, y = rng.normal(0, .22 if i % 3 else .57, 2)
            if x*x + y*y < .97:
                point = pixels(np.array([298, 298]) + 280 * np.array([x, y]))
                cv.circle(paper, point, int(rng.integers(1, 4)), (89, 107, 120), -1, cv.LINE_AA)
                cv.circle(paper, (point[0] - 1, point[1]), 1, (32, 32, 32), -1, cv.LINE_AA)
        projected = cv.warpPerspective(paper, mapping @ to_plane, size, borderValue=background)
        coverage = cv.warpPerspective(mask, mapping @ to_plane, size)
        image[coverage > 120] = projected[coverage > 120]

    if "neighbor" in flags:
        face(np.array([[221, 12, 14], [-34, 214, 413], [0, -.07, 1]]), False)
    if "blank" not in flags:
        face(matrix, "damage" in flags)
    if "edges" in flags:
        # Contrasting straight external paper edge with a thin dark seam.
        cv.rectangle(image, (0, 19), (138, 698), (183, 197, 197), -1)
        cv.line(image, (138, 20), (138, 697), (66, 75, 88), 4, cv.LINE_AA)
    if "paper_clutter" in flags:
        # A low-gradient, narrow oblique shadow, pin heads and a partial sheet edge.
        shading = np.zeros(image.shape[:2], np.uint8)
        cv.line(shading, (170, 275), (819, 392), 46, 7, cv.LINE_AA)
        shade = cv.GaussianBlur(shading, (23, 23), 4.5).astype(np.int16)
        image[:] = (image.astype(np.int16) - shade[..., None]).clip(0, 255)
        cv.line(image, (781, 173), (830, 529), (166, 164, 161), 2, cv.LINE_AA)
        for pin in ((268, 176), (506, 344), (779, 521)):
            cv.circle(image, pin, 6, (81, 83, 87), -1, cv.LINE_AA)
            cv.circle(image, (pin[0]-1, pin[1]-1), 3, (194, 199, 204), -1, cv.LINE_AA)


    if "shadow_stripe" in flags:
        shadow = np.zeros(image.shape[:2], np.uint8)
        cv.line(shadow, (327, 103), (692, 557), 61, 8, cv.LINE_AA)
        image[:] = np.maximum(0, image.astype(np.int16) -
                              cv.GaussianBlur(shadow, (17, 17), 3.2)[..., None])

    material = {"dark": (28, 29, 34), "black": (18, 19, 20), "gold": (66, 122, 171), "steel": (146, 156, 162)}
    fins = {"violet": (157, 64, 190), "green": (47, 173, 91), "pale": (212, 224, 214)}
    entries, scores, axes = [], [], []
    owner = np.zeros(image.shape[:2], np.uint8) if suite in ("cam06", "cam07") else None
    for i, (contact, tail, width, style, fin) in enumerate(arrows):
        tip = np.asarray(project(matrix, contact))
        tail = np.asarray(tail)
        axis = (tail - tip) / np.linalg.norm(tail - tip)
        normal = np.array([-axis[1], axis[0]])
        ink = material[style]
        if "paper_seam" in flags:
            for side, tone in ((-1, (194, 228, 237)), (1, (86, 95, 173))):
                patch = [pixels(tip + a * axis + b * side * normal)
                         for a, b in ((-37, 0), (66, 0), (66, 18), (-37, 18))]
                cv.fillConvexPoly(image, np.asarray(patch, np.int32), tone, cv.LINE_AA)
        if "decoy" in flags and i == 0:
            # An old tear nearly aligned with the shaft but separated from the end.
            cv.line(image, pixels(tip - axis * 14 + normal * 2), pixels(tip - axis * 48 + normal * 3),
                    (79, 91, 100), 3, cv.LINE_AA)
        cv.line(image, pixels(tip), pixels(tail), ink, width, cv.LINE_AA)
        if owner is not None:
            cv.line(owner, pixels(tip), pixels(tail), i + 1, width, cv.LINE_8)
        if style in ("gold", "steel"):
            cv.line(image, pixels(tip + normal), pixels(tail + normal), tuple(min(255, v + 39) for v in ink),
                    1, cv.LINE_AA)
        if fin:
            fin_length = 121 if "long_fin" in flags else 42
            polygon = np.array([tail + normal * 12 - axis * 2, tail - normal * 11,
                                 tail - axis * (fin_length - 7) - normal * 2, tail - axis * fin_length + normal * 2])
            alpha = np.zeros(image.shape[:2], np.uint8)
            cv.fillConvexPoly(alpha, np.rint(polygon).astype(np.int32), 255, cv.LINE_AA)
            if "soft_fin" in flags:
                alpha = cv.GaussianBlur(alpha, (21, 21), 3.8)
            lo, hi = np.nonzero(alpha)
            mix = alpha[lo, hi, None].astype(float) / 255
            image[lo, hi] = np.rint(image[lo, hi] * (1 - mix) + np.array(fins[fin]) * mix).astype(np.uint8)
            if owner is not None:
                owner[alpha >= 128] = 0
        tail_position = tail
        if "nocks" in flags and fin:
            collar = tail + 7 * axis
            nock = tail + 18 * axis
            tail_position = nock
            angle = np.degrees(np.arctan2(axis[1], axis[0]))
            cv.line(image, pixels(tail - 3 * axis), pixels(nock), (66, 72, 81), 13, cv.LINE_AA)
            if owner is not None:
                cv.line(owner, pixels(tail - 3 * axis), pixels(nock), 0, 13, cv.LINE_8)
            cv.ellipse(image, pixels(nock), (13, 8), angle, 0, 360, (156, 106, 52) if i == 0 else
                       (62, 146, 185), -1, cv.LINE_AA)
            cv.ellipse(image, pixels(collar), (6, 8), angle, 0, 360, (215, 226, 225), -1, cv.LINE_AA)
            cv.circle(image, pixels(collar + normal * 2), 3, (239, 249, 246), -1, cv.LINE_AA)
            if "partial_nock" in flags and i == 1:
                cv.line(image, pixels(nock - normal * 13 + 4 * axis), pixels(nock + normal * 13 + 4 * axis),
                        (97, 105, 117), 11, cv.LINE_AA)
        if "occluder" in flags:
            middle = tip + .43 * (tail - tip)
            # A narrow transverse object fully obscures the shaft for about 26 pixels.
            cv.line(image, pixels(middle - normal * 19), pixels(middle + normal * 19), (76, 80, 83), 24, cv.LINE_AA)
            if owner is not None:
                cv.line(owner, pixels(middle - normal * 19), pixels(middle + normal * 19), 0, 24, cv.LINE_8)
        hidden = "all_hidden" in flags or "hidden" in flags and i == 0
        if hidden:
            cv.ellipse(image, pixels(tip + axis * 11), (29, 19), -31, 0, 360, (83, 104, 119), -1, cv.LINE_AA)
            if owner is not None:
                cv.ellipse(owner, pixels(tip + axis * 11), (29, 19), -31, 0, 360, 0, -1, cv.LINE_8)
        entries.append(None if hidden else tip.tolist())
        scores.append(score(contact, 6, 0)["points"])
        axes.append([tail_position.tolist(), tip.tolist()])

    visible_spans = []
    if owner is not None:
        for i, (tail, tip) in enumerate(axes):
            length = np.linalg.norm(np.subtract(tip, tail))
            samples = np.linspace(tail, tip, int(length) + 1)
            xy = np.rint(samples).astype(int)
            valid = ((xy >= 0) & (xy < size)).all(axis=1)
            visible = np.zeros(len(samples), dtype=bool)
            visible[valid] = owner[xy[valid, 1], xy[valid, 0]] == i + 1
            # A later shaft can obscure the tip even without an explicit contact mask.
            if not visible[-1]:
                entries[i] = None
            transitions = np.flatnonzero(np.diff(np.r_[False, visible, False]))
            visible_spans.append([[samples[a].tolist(), samples[b-1].tolist()]
                                  for a, b in transitions.reshape(-1, 2) if b - a >= 2])
    if "blur" in flags:
        image = cv.GaussianBlur(image, (9, 9), 1.65)
    if "resize" in flags:
        resized = (1530, 1094)
        image = cv.resize(image, resized, interpolation=cv.INTER_LINEAR)
        sx, sy = [after / before for after, before in zip(resized, size)]
        resize = np.array([[sx, 0, (sx-1)/2], [0, sy, (sy-1)/2], [0, 0, 1]])
        matrix = resize @ matrix
        entries = [project(resize, entry) if entry is not None else None for entry in entries]
        axes = [[project(resize, point) for point in axis] for axis in axes]
    row = {
        "media_path": f"cam03-{name}.png", "format": "photo/png", "data_kind": "synthetic", "split": "dev",
        "physical_series_id": f"cam03-{name}", "session": f"cam03-{seed}", "venue": None,
        "device": "deterministic OpenCV rendering", "source": {"url": None, "clip_timestamp_s": None,
                "license_or_permission": "Generated local fixture"},
        "declared_target_profile": PROFILE, "declared_target_diameter_mm": DIAMETER_MM, "shaft_diameter_mm": 6,
        "actual_expected_arrow_count": len(arrows), "verified_coordinates": entries, "verified_scores": scores,
        "ground_truth": {"source": "independent scene parameters: projected paper contact and image-space shaft",
                         "uncertainty": "rasterized tip ±1 px", "occluded": [i for i, point in enumerate(entries) if point is None],
                         "shaft_axes_original_px": axes},
        "original_to_truth_normalized": np.linalg.inv(matrix).tolist() if "blank" not in flags else None,
        "calibration_expected": "blank" not in flags,
    }
    if suite == "cam05":
        row["ground_truth"]["contact_visibility_exhaustive"] = True
        row["media_path"] = f"cam05-{name}.png"
        row["physical_series_id"] = "cam05-pair" if name in PAIR_VIEWS else f"cam05-{name}"
        row["session"] = "cam05-pair-session" if name in PAIR_VIEWS else f"cam05-{seed}"
        row["split"] = "held-out" if name in CAM05_HELD_OUT else "dev"
    if suite == "cam09":
        row.update(media_path=f"cam09-{name}.png", physical_series_id="cam09-pair", session="cam09-pair-session")
        row["ground_truth"]["contact_visibility_exhaustive"] = True
    if suite in ("cam06", "cam07"):
        held_out = CAM06_HELD_OUT if suite == "cam06" else CAM07_HELD_OUT
        row.update(media_path=f"{suite}-{name}.png", physical_series_id=f"{suite}-{name}",
                   session=f"{suite}-{seed}", split="held-out" if name in held_out else "dev")
        row["ground_truth"].update(contact_visibility_exhaustive=True, shaft_visible_spans_original_px=visible_spans)
    return image, row


def generate(directory, suite="cam03"):
    import cv2 as cv

    directory.mkdir(parents=True, exist_ok=True)
    if any(directory.iterdir()):
        raise ValueError(f"Use an empty directory for {suite.upper()} fixtures")
    rows, views = [], []
    names = {"cam05": CAM05_DEV | CAM05_HELD_OUT | PAIR_VIEWS,
             "cam06": CAM06_DEV | CAM06_HELD_OUT, "cam07": CAM07_DEV | CAM07_HELD_OUT,
             "cam09": PAIR_VIEWS}.get(suite, DEV)
    for name in names:
        image, row = render(name, suite)
        ok, png = cv.imencode(".png", image)
        if not ok:
            raise ValueError("Cannot encode synthetic PNG")
        data = png.tobytes()
        write_new_file(directory / row["media_path"], data)
        row["media_sha256"] = hashlib.sha256(data).hexdigest()
        rows.append(row)
        if suite == "cam05" and name in PAIR_VIEWS:
            import numpy as np

            matrix = np.linalg.inv(row["original_to_truth_normalized"])
            views.append({"id": name, "media_path": row["media_path"],
                          "marker": {"image_original_px": [project(matrix, p) for p in MARKER_LANDMARKS],
                                     "target_normalized": MARKER_LANDMARKS, "coplanar_verified": True},
                          "check_image_original_px": [project(matrix, p) for p in CHECK_LANDMARKS]})
    path = directory / f"{suite}-manifest.json"
    write_new_file(path, (json.dumps({"schema_version": SCHEMA_VERSION, "samples": rows}, indent=2) + "\n").encode())
    if views:
        pair = {"physical_series_id": "cam05-pair", "same_series_verified": True, "synthetic": True,
                "check_target_normalized": CHECK_LANDMARKS, "check_uncertainty_normalized": .004, "views": views}
        write_new_file(directory / "cam05-pair.json", (json.dumps(pair, indent=2) + "\n").encode())
    return path
