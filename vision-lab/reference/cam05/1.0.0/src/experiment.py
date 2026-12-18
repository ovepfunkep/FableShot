import cv2 as cv
import numpy as np

def paired_axes(image, calibration):
    gray = cv.cvtColor(image, cv.COLOR_BGR2GRAY)
    h, w = gray.shape
    center = np.array(calibration["center_original_px"])
    outline = np.array(calibration["outline_original_px"])
    radius = np.median(np.linalg.norm(outline-center, axis=1))
    lines = cv.createLineSegmentDetector().detect(gray)[0]
    if lines is None:
        return []
    segments = []
    for endpoints in lines[:, 0].reshape(-1, 2, 2):
        a, b = sorted(endpoints, key=lambda p: np.linalg.norm(p-center))
        length = np.linalg.norm(b-a)
        if length >= max(12, .13*radius) and min(np.linalg.norm(p-center) for p in (a,b)) < 1.15*radius:
            segments.append((a, b, (b-a)/length, length))
    def samples(points):
        pixels = np.rint(points).astype(int)
        return gray[pixels[:,1].clip(0,h-1), pixels[:,0].clip(0,w-1)].astype(float)
    proposals = []
    for i,(a,b,axis,length) in enumerate(segments):
        normal = np.array([-axis[1],axis[0]])
        for c,d,axis2,_ in segments[i+1:]:
            if axis@axis2 < np.cos(np.deg2rad(7)):
                continue
            start = max(0, (c-a)@axis)
            end = min(length, (d-a)@axis)
            if end-start < max(12,.11*radius):
                continue
            midpoint = a+(start+end)/2*axis
            offset = (c-midpoint)@normal + ((midpoint-c)@axis)/(axis2@axis)*(axis2@normal)
            width = abs(offset)
            if not max(2,.015*radius) <= width <= .12*radius:
                continue
            origin = midpoint+.5*offset*normal
            direction = axis+axis2
            direction /= np.linalg.norm(direction)
            side = np.array([-direction[1],direction[0]])
            distances = np.arange(-int(np.hypot(w,h)), int(np.hypot(w,h))+1)
            xy = origin+distances[:,None]*direction
            valid = ((xy[:,0]>=0)&(xy[:,0]<w-1)&(xy[:,1]>=0)&(xy[:,1]<h-1))
            xy = xy[valid]
            if len(xy)<3: continue
            # Support from both brighter flanks; allow a single edge to continue
            # through a crossing only when enough paired evidence survives.
            middle = samples(xy)
            left = samples(xy+(.5*width+2)*side)-middle
            right = samples(xy-(.5*width+2)*side)-middle
            strong = np.minimum(left,right)>13
            weak = (np.maximum(left,right)>17)&(middle<126)
            pivot = np.argmin(np.linalg.norm(xy-origin,axis=1))
            if strong[max(0,pivot-5):pivot+6].mean()<.55: continue
            def walk(step):
                last = pivot
                for j in range(pivot+step, len(xy) if step>0 else -1, step):
                    if weak[j]: last=j
                    if abs(j-last)>max(4,width): break
                return last
            first,last = walk(-1),walk(1)
            near, far = xy[first],xy[last]
            border = min(far[0],far[1],w-1-far[0],h-1-far[1])
            # Require extension towards the frame edge and substantial evidence
            # across the face. This rejects short, straight-looking ring arcs.
            if border>max(12,.18*radius) or last-first<.58*radius or np.linalg.norm(near-center)>.98*radius: continue
            fraction = strong[first:last+1].mean()
            if fraction<.32: continue
            # Detect end of the material, requiring paper on both sides ahead.
            pad = max(3,round(width*.65))
            ahead = slice(max(0,first-pad-2), max(0,first-2))
            uniform = (np.maximum(abs(left[ahead]),abs(right[ahead]))<22)
            has_tip = len(uniform)>=3 and uniform.mean()>=.6 and strong[first:first+pad+4].mean()>=.45
            proposals.append((fraction*(last-first),near,far,width,has_tip))
    kept = []
    for rank,a,b,width,tip in sorted(proposals,key=lambda x:-x[0]):
        v = (b-a)/np.linalg.norm(b-a)
        side = np.array([-v[1],v[0]])
        if any(abs((p-a)@side)<max(width,dia) and abs((q-b)@side)<max(width,dia)
               for _,p,q,dia,_ in kept): continue
        kept.append((rank,a,b,width,tip))
    return [{"shaft_ends":[{"original_px":p.tolist()} for p in (b,a)],
             "entry":{"original_px":a.tolist()} if tip else None,
             "width_px":float(width),"source":"paired_edges_to_frame"} for _,a,b,width,tip in kept]
