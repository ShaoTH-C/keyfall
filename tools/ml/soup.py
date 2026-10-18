import argparse

import torch


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("a")
    ap.add_argument("b")
    ap.add_argument("--alpha", type=float, default=0.5)
    a = ap.parse_args()
    sa = torch.load(a.a, map_location="cpu", weights_only=False)
    sb = torch.load(a.b, map_location="cpu", weights_only=False)
    assert sa["width"] == sb["width"] and sa.get("arch") == sb.get("arch")
    model = {}
    for k, v in sa["model"].items():
        w = sb["model"][k]
        model[k] = (a.alpha * v.float() + (1 - a.alpha) * w.float()).to(v.dtype) if v.is_floating_point() else v
    out = dict(sa, model=model, soup={"a": a.a, "b": a.b, "alpha": a.alpha})
    torch.save(out, a.out)
    print(f"{a.out}: {a.alpha} x {a.a} + {1 - a.alpha:.2f} x {a.b}")


if __name__ == "__main__":
    main()
