import cv2 as cv
import numpy as np

def paper_maps(im, cal):
    yy,xx=np.indices(im.shape[:2],dtype=np.float32)
    m=np.asarray(cal["original_to_normalized"])
    k=m[2,0]*xx+m[2,1]*yy+m[2,2]
    r=np.hypot((m[0,0]*xx+m[0,1]*yy+m[0,2])/k,(m[1,0]*xx+m[1,1]*yy+m[1,2])/k)
    lab=cv.cvtColor(im,cv.COLOR_BGR2LAB).astype(np.float32)
    evidence=np.zeros_like(r)
    foreign=np.zeros_like(r)
    for band in range(5):
        area=(r>=.2*band)&(r<.2*(band+1))
        clean=area&(r>.2*band+.024)&(r<.2*(band+1)-.024)
        if not np.any(clean): continue
        typical=np.median(lab[clean],axis=0)
        delta=lab-typical
        chroma=np.linalg.norm(delta[:,:,1:],axis=2)
        # A soft additional channel keeps white ink and green shafts visible.
        foreign[area]=np.minimum(120,.8*chroma[area]+.35*np.abs(delta[:,:,0][area]))
        evidence[area]=np.maximum(0,-delta[:,:,0][area])
    return r,evidence,foreign

def inspect(im,cal,seeds,mode):
    radius,dark,foreign=paper_maps(im,cal)
    ref_radius=np.median(np.linalg.norm(np.array(cal["outline_original_px"])-cal["center_original_px"],axis=1))
    center=np.array(cal["center_original_px"])
    y,x=np.indices(radius.shape,dtype=np.float32)
    if mode=="soft": dark=np.maximum(dark,foreign*.8)
    if mode=="black": dark=np.where(foreign>34,125,dark).astype(np.float32)
    gray=cv.cvtColor(im,cv.COLOR_BGR2GRAY).astype(np.float32)
    proposals=[]
    for seed in seeds:
        outer,inner=np.array([p["original_px"] for p in seed["shaft_ends"]])
        axis=outer-inner
        axis/=np.linalg.norm(axis)
        width=seed["width_px"]
        normal=np.array([-axis[1],axis[0]])
        # Test all possible ends on the face in the vicinity of this long strip,
        # including a neighbouring shaft sharing part of the same projection.
        along=(x-inner[0])*axis[0]+(y-inner[1])*axis[1]
        across=(x-inner[0])*normal[0]+(y-inner[1])*normal[1]
        mask=(radius<.96)&(np.abs(across)<max(3*width,.12*ref_radius))&(along<.5*ref_radius)
        py,px=np.where(mask)
        if not len(px): continue
        points=np.stack((px,py),axis=1)
        for angle in np.arange(-12,13,3):
            rad=np.deg2rad(angle)
            v=axis*np.cos(rad)+normal*np.sin(rad)
            n=np.array([-v[1],v[0]])
            def sample(channel,t,s):
                q=points+t*v+s*n
                a,b=np.rint(q).astype(int).T
                return channel[b.clip(0,im.shape[0]-1),a.clip(0,im.shape[1]-1)]
            for diam in (max(2.5,width*.58),width*.9):
                flank=diam*.5+1.6
                def profiles(t):
                    core=sample(gray,t,0)
                    return np.minimum(sample(gray,t,flank)-core,sample(gray,t,-flank)-core)
                close=np.mean([profiles(t) for t in (3,6,9,12)],axis=0)
                long=np.mean([profiles(t) for t in (15,21,28,36)],axis=0)
                inside=np.mean([sample(dark,t,0) for t in (2,4,7,10)],axis=0)
                before=np.mean([sample(dark,t,0) for t in (-3,-5,-8)],axis=0)
                transition=inside-before
                # The cap must change brightness/colour, and two sides of the
                # subsequent strip must stay distinct over a finite length.
                value=np.minimum(90,transition)+.60*np.minimum(85,close)+.45*np.minimum(65,long)
                ok=(transition>22)&(inside>30)&(close>12)&(long>6)
                idx=np.where(ok)[0]
                if not len(idx):continue
                for j in idx[np.argsort(value[idx])[-16:]]:
                    proposals.append((float(value[j]),points[j],v,diam,outer))
    accepted=[]
    for rank,p,v,d,outer in sorted(proposals,key=lambda item:-item[0]):
        if any(np.linalg.norm(p-q)<max(2*d,2*d0) for _,q,_,d0,_ in accepted): continue
        # The extended centreline has to rejoin the frame-edge bundle.
        n=np.array([-v[1],v[0]])
        if abs((outer-p)@n)>max(3*d,.12*ref_radius): continue
        accepted.append((rank,p,v,d,outer))
    return accepted
