"""Verify frozen source bytes, then optionally a private replay and its arrays."""
import argparse
from hashlib import sha256
import json
from pathlib import Path

root=Path(__file__).resolve().parent

def digest(path):
    return sha256(path.read_bytes()).hexdigest()

def check(ok, label):
    if not ok: raise SystemExit("Mismatch: "+label)

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--case",choices=("capture","group"))
    parser.add_argument("--output",type=Path)
    args=parser.parse_args()
    if bool(args.case)!=bool(args.output): parser.error("Use --case and --output together")
    for line in (root/"SHA256SUMS").read_text().splitlines():
        expected,name=line.split("  ",1)
        check(digest(root/name)==expected,name)
    if args.output:
        import numpy as np
        out=args.output
        golden=json.loads((root/"goldens.json").read_text())[args.case]
        index=json.loads((out/"index.json").read_bytes())
        check(index["run"]["photo_sha256"]==golden["photo_sha256"],"input")
        check(digest(out/"result.json")==golden["result_sha256"],"result")
        check(digest(out/"calibration.json")==golden["calibration_sha256"],"calibration")
        if index["run"]["trace"]:
            check(index["run"]["stages"]==golden["stages"],"stage coverage")
            for record in index["records"]:
                path=out/record["file"]
                check(digest(path)==record["digest"],path.name)
                arrays=[]
                def visit(obj):
                    if isinstance(obj,dict):
                        if set(obj)=={"array","shape","dtype","sha256"}: arrays.append(obj)
                        else:
                            for val in obj.values(): visit(val)
                    elif isinstance(obj,list):
                        for val in obj: visit(val)
                visit(json.loads(path.read_bytes()))
                if arrays:
                    with np.load(path.with_suffix(".npz"),allow_pickle=False) as data:
                        for a in arrays:
                            actual=data[a["array"]]
                            check(list(actual.shape)==a["shape"] and actual.dtype.str==a["dtype"] and
                                  sha256(actual.tobytes()).hexdigest()==a["sha256"],path.name+"/"+a["array"])
            records=json.dumps(index["records"],sort_keys=True,separators=(",",":")).encode()
            check(sha256(records).hexdigest()==golden["trace_sha256"],"stage outputs or order")
    print("Verified",args.case or "source package")

if __name__=="__main__": main()
