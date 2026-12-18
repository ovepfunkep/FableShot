import ctypes
import inspect
from pathlib import Path
from unittest.mock import patch
import numpy as np
import contact_review
import bundle_review

lib=ctypes.CDLL(str(Path(__file__).with_name('contact_kernel.dll')))
ptr=np.ctypeslib.ndpointer
lib.caps.argtypes=[ptr(dtype=np.float32,ndim=2,flags='C_CONTIGUOUS')]*2 + [
    ctypes.c_int,ctypes.c_int,ptr(dtype=np.int32,ndim=2,flags='C_CONTIGUOUS'),ctypes.c_int,
    ctypes.c_double,ctypes.c_double,ctypes.c_double,ptr(dtype=np.float32,ndim=1,flags='C_CONTIGUOUS')]
lib.caps.restype=None

def kernel(gray,dark,points,v,diam):
    values=np.empty(len(points),dtype=np.float32)
    lib.caps(gray,dark,gray.shape[1],gray.shape[0],np.ascontiguousarray(points,dtype=np.int32),
             len(points),*v,diam*.5+1.6,values)
    return values

def install(stack):
    # Keep candidate ordering and all decisions from the original experiment.
    code=inspect.getsource(contact_review.inspect)
    code=code.replace("    proposals=[]","    dark=np.ascontiguousarray(dark,dtype=np.float32)\n    proposals=[]")
    start=code.index('                flank=')
    stop=code.index('                if not len(idx)',start)
    code=code[:start]+'''                value=kernel(gray,dark,points,v,diam)
                idx=np.where(value>=0)[0]
'''+code[stop:]
    scope=dict(vars(contact_review),kernel=kernel)
    exec(code,scope)
    stack.enter_context(patch.object(bundle_review,'inspect',scope['inspect']))

def install_strips(stack):
    import shafts03
    compiled=ctypes.CDLL(str(Path(__file__).with_name('strips.dll')))
    arr=ptr(dtype=np.float32,flags='C_CONTIGUOUS')
    compiled.strip.argtypes=[arr,*([ctypes.c_int]*4),ptr(dtype=np.int32,flags='C_CONTIGUOUS'),
                             ctypes.c_int,arr,arr]
    compiled.strip.restype=None
    original=shafts03.strip_response
    def strip(colors, offsets, radii):
        if not isinstance(offsets,slice) or colors.ndim!=3:
            return original(colors,offsets,radii)
        count=offsets.stop-offsets.start
        strength=np.empty((len(colors),count),np.float32)
        chosen=np.empty_like(strength)
        compiled.strip(np.ascontiguousarray(colors),len(colors),colors.shape[1],offsets.start,count,
                       np.array(radii,np.int32),len(radii),strength,chosen)
        return strength,chosen
    stack.enter_context(patch.object(shafts03,'strip_response',strip))

def install_tracks(stack):
    import ridge_tracks
    compiled=ctypes.CDLL(str(Path(__file__).with_name('track_kernel.dll')))
    doubles=ptr(dtype=np.float64,flags='C_CONTIGUOUS')
    integers=ptr(dtype=np.int32,flags='C_CONTIGUOUS')
    compiled.track.argtypes=[ptr(dtype=np.float32,flags='C_CONTIGUOUS'),doubles,doubles,doubles,
                             *([ctypes.c_int]*3),*([ctypes.c_double]*8),doubles,integers,doubles]
    compiled.track.restype=ctypes.c_int
    code=inspect.getsource(ridge_tracks.tracks)
    code=code.replace('    candidates=[]','''    rings=np.ascontiguousarray(rings,dtype=np.float64)
    evidence=np.ascontiguousarray(np.maximum(dark,.8*foreign),dtype=np.float64)
    workspace=int(np.hypot(w,h))+2
    scratch=np.empty(4*workspace)
    hits=np.empty(workspace,np.int32)
    merits=np.empty(workspace)
    candidates=[]''')
    start=code.index('                lum=read')
    end=code.index('    keep=[]',start)
    code=code[:start]+'''                xy=np.ascontiguousarray(xy)
                for d in (max(2.5,seed["width_px"]*.55),seed["width_px"]*.90):
                    count=compiled.track(gray,rings,evidence,xy,len(xy),w,h,*p,*v,d,radius,*center,scratch,hits,merits)
                    for j,merit in zip(hits[:count],merits[:count]):
                        candidates.append((merit,xy[j],xy[-1],float(d),v))
'''+code[end:]
    scope=dict(vars(ridge_tracks),compiled=compiled)
    exec(code,scope)
    stack.enter_context(patch.object(bundle_review,'tracks',scope['tracks']))

def install_directed(stack):
    """Try independent blur scales in parallel, and only investigate directed tails."""
    import shafts03
    from concurrent.futures import ThreadPoolExecutor
    original=shafts03.directions_from_seed
    def directed(image,matrix,seed):
        if seed.direction_support>0:
            yield from original(image,matrix,seed)
    stack.enter_context(patch.object(shafts03,'directions_from_seed',directed))
    code=inspect.getsource(shafts03.tail_seeds)
    code=code.replace('    for sigma in (2., 3.5, 6., 10.):','    def scale_peaks(sigma):')
    code=code.replace('        candidates.extend(TailSeed','        return list(TailSeed')
    code=code.replace('    seeds, cells =', '''    with ThreadPoolExecutor(max_workers=4) as pool:
        for peaks in pool.map(scale_peaks,(2.,3.5,6.,10.)):
            candidates.extend(peaks)
    seeds, cells =''')
    scope=dict(vars(shafts03),ThreadPoolExecutor=ThreadPoolExecutor)
    exec(code,scope)
    stack.enter_context(patch.object(shafts03,'tail_seeds',scope['tail_seeds']))
