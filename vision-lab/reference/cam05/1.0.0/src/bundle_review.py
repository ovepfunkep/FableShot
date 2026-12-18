import cv2 as cv
import numpy as np
from core import score
from vision import analyze
from contact_review import inspect
from experiment import paired_axes
from ridge_tracks import tracks

def norm(v):
    return v / np.linalg.norm(v)

def reconcile(im, cal, rows, caps):
    gray=cv.cvtColor(im,cv.COLOR_BGR2GRAY).astype(float)
    m=np.array(cal["original_to_normalized"])
    def samples(xy):
        x,y=np.rint(xy).astype(int).T
        return gray[y.clip(0,gray.shape[0]-1),x.clip(0,gray.shape[1]-1)]
    def paper(p):
        uv=m@np.r_[p,1.]
        return uv[:2]/uv[2]
    fitted=[]
    for merit,initial,border,d,axis in rows:
        best=None
        for rank,p,v,diam,_ in caps:
            vec=border-p
            length=np.linalg.norm(vec)
            unit=norm(vec)
            if axis@unit<.989 or v@unit<.975:continue
            if np.linalg.norm(p-initial)>.55*np.linalg.norm(border-initial):continue
            side=np.array([-unit[1],unit[0]])
            t=np.arange(1,length)
            xy=p+t[:,None]*unit
            # Compare absolute support lengths; end-only texture cannot win merely
            # by having a good mean over a very short axis.
            dist=(diam*.5*(1+.7*t/length)+1.2)[:,None]*side
            core=samples(xy)
            prom=np.minimum(samples(xy+dist),samples(xy-dist))-core
            weight=np.clip(prom,0,45).sum()+8*rank
            if best is None or weight>best[0]: best=(weight,p.astype(float),diam)
        p=best[1] if best else initial.copy()
        fitted.append(dict(p=p,b=border.copy(),d=d,raw=initial,kind="visible" if best else "uncertain"))
    # Resolve order only for isolated crossings with a long axis whose support
    # continues well to both sides; a merged bundle has no individual endpoint.
    for i,a in enumerate(fitted):
        p=a["p"].copy()
        v=norm(a["b"]-p)
        for j,b in enumerate(fitted):
            if i==j:continue
            q=b["p"]
            shared_tip=np.linalg.norm(a["raw"]-b["raw"])<max(2*a["d"],2*b["d"])
            if np.linalg.norm(p-q)<2*max(a["d"],b["d"]):
                a["kind"]="bundle"
                break
            if shared_tip:
                # The long axes merge, but an independently supported local cap
                # can remain visible. Its association to a shaft is uncertain.
                if a["kind"]=="visible":
                    a["kind"]="visible_unassigned"
                continue
            w=norm(b["b"]-q)
            mat=np.stack((v,-w),axis=1)
            if abs(np.linalg.det(mat))<.25:continue
            ta,tb=np.linalg.solve(mat,q-p)
            if -2*a["d"]<ta<3*a["d"] and 2*b["d"]<tb<np.linalg.norm(b["b"]-q)-2*b["d"]:
                a["p"]=p+ta*v
                a["kind"]="crossing"
                break
    results=[]
    for a in fitted:
        p=a["p"]
        uv=paper(p)
        delta=cal["uncertainty_normalized"]+np.linalg.norm(paper(p+np.array([a["d"]*.5,0]))-uv)
        amounts=sorted({score(norm(uv)*max(0,np.linalg.norm(uv)+sign*delta),6)["points"] for sign in (-1,1)})
        results.append({"border":a["b"].tolist(),"end":p.tolist(),"state":a["kind"],
                        "estimated_score":score(uv,6)["points"] if a["kind"]!="bundle" and a["kind"]!="uncertain" else None,
                        "range":amounts if a["kind"]!="bundle" and a["kind"]!="uncertain" else None})
    return sorted(results,key=lambda row:row["end"][1]+.09*(row["border"][1]-row["end"][1]))

def review_photo(im,frame,mode="soft"):
    base=analyze(im,frame,algorithm="cam05",shaft_mm=6,assets=False)
    if base.get("shaft_diagnostics",{}).get("anchored_axes",0) or base["calibration"]["status"]!="calibrated":
        return "original",base["candidates"]
    cal=base["calibration"]
    seeds=paired_axes(im,cal)
    return "ridge",reconcile(im,cal,tracks(im,cal,seeds,mode),inspect(im,cal,seeds,mode))
