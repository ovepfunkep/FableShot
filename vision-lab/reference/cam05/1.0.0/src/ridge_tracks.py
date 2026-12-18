import cv2 as cv
import numpy as np
from contact_review import paper_maps

def tracks(im, cal, seeds, mode):
    rings, dark, foreign = paper_maps(im,cal)
    radius = np.median(np.linalg.norm(np.array(cal["outline_original_px"])-cal["center_original_px"],axis=1))
    center=np.array(cal["center_original_px"])
    gray=cv.cvtColor(im,cv.COLOR_BGR2GRAY).astype(np.float32)
    if mode=="black":
        gray=np.where(foreign>34,0,gray).astype(np.float32)
    h,w=gray.shape
    def read(channel, p):
        x,y=np.rint(p).astype(int).T
        return channel[y.clip(0,h-1),x.clip(0,w-1)]
    candidates=[]
    for seed in seeds:
        outer,inner=np.array([p["original_px"] for p in seed["shaft_ends"]])
        axis=outer-inner
        axis/=np.linalg.norm(axis)
        normal=np.array([-axis[1],axis[0]])
        # A family spans distinct lines that share a projection near the face.
        for deg in np.arange(-12,12.1,1):
            v=axis*np.cos(np.deg2rad(deg))+normal*np.sin(np.deg2rad(deg))
            n=np.array([-v[1],v[0]])
            for shift in np.arange(-.16*radius,.16*radius,1.5):
                p=inner+shift*n
                xy=p+np.arange(-int(2*radius),int(np.hypot(w,h)))[:,None]*v
                xy=xy[(xy[:,0]>=1)&(xy[:,0]<w-1)&(xy[:,1]>=1)&(xy[:,1]<h-1)]
                if len(xy)<radius*.7 or np.linalg.norm(xy[-1]-outer)>.24*radius: continue
                lum=read(gray,xy)
                rr=read(rings,xy)
                fg=read(dark,xy)
                if mode=="soft": fg=np.maximum(fg,.8*read(foreign,xy))
                if mode=="black": fg=np.where(read(foreign,xy)>34,125,fg)
                for d in (max(2.5,seed["width_px"]*.55),seed["width_px"]*.90):
                    # Permit apparent widening towards the camera.
                    widths=d*np.clip(1+(xy-p)@v/radius*.65,.75,2.2)
                    offset=(widths[:,None]*.5+1.4)*n
                    l=read(gray,xy+offset)-lum
                    r=read(gray,xy-offset)-lum
                    both=np.minimum(l,r)
                    ridge=np.clip(both,0,60)
                    local=cv.blur(ridge.reshape(1,-1),(7,1)).ravel()
                    # Search backwards only through a continuous run of material.
                    ink=(fg>23)&(lum<150)&(rr<.96)
                    for j in np.flatnonzero(ink & ~np.r_[False,ink[:-1]]):
                        if j<10 or j+44>=len(lum) or rr[j]>.92:continue
                        a=xy[j]
                        if np.linalg.norm(a-center) >= np.linalg.norm(xy[-1]-center):continue
                        if (ink[j:j+14].mean()<.85 or np.median(fg[j-7:j-2])>28
                            or np.mean(local[j+4:j+23])<13):continue
                        # Distributed edge support prevents a short edge at a ring
                        # boundary from borrowing an unrelated distant shaft.
                        tail=local[j+4:]
                        blocks=np.array_split(tail,max(2,len(tail)//18))
                        support=np.array([np.mean(block>11) for block in blocks])
                        if np.mean(support>.42)<.48 or np.mean(tail>11)<.43:continue
                        merit=(np.sum(np.minimum(tail,48)) + 15*len(tail)*np.mean(support>.5))/radius
                        candidates.append((float(merit),a,xy[-1],float(d),v))
    keep=[]
    for val,p,b,d,v in sorted(candidates,key=lambda row:-row[0]):
        # Suppress only lines occupying the same corridor over the common span.
        duplicate=False
        for _,q,end,d2,v2 in keep:
            normal=np.array([-v2[1],v2[0]])
            offsets=np.abs(np.array([p+(b-p)*f-q for f in (.15,.45,.75,.95)])@normal)
            if np.mean(offsets) < .7*(d+d2)+1 or (np.linalg.norm(p-q)<max(d,d2)*1.5 and np.linalg.norm(b-end)<.12*radius):
                duplicate=True
                break
        if not duplicate:keep.append((val,p,b,d,v))
    return keep
