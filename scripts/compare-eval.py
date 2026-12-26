#!/usr/bin/env python3
"""Compare two llama-eval-callback logs (CPU reference vs Hexagon) node by node.

    python3 compare-eval.py cpu.log hex.log [threshold]

llama-eval-callback prints, for every graph node, a header line, up to 3 sampled values per
dimension (first and last), and the sum of all elements. Nodes are matched by name (and occurrence
number when a name repeats). For each node the sampled values are compared; the error is
max|a-b| / max(max|a|, max|b|, 1e-3). Nodes above the threshold (default 0.03, well above fp16
noise) are listed in graph order: the FIRST one is where the Hexagon result starts to go wrong.
"""
import re
import sys

HEAD = re.compile(r'common_debug_cb_eval:\s+(.+?) = \((\w+)\)\s+(\S+?)\((.*)\}\) = \{([^}]*)\}\s*$')
NUM = re.compile(r'[-+]?(?:\d+\.\d*|\.\d+|\d+)(?:[eE][-+]?\d+)?|nan|inf', re.I)


def parse(path):
    nodes, seen, cur = [], {}, None
    with open(path, encoding='utf-8', errors='replace') as f:
        for line in f:
            line = line.rstrip('\n')
            m = HEAD.search(line)
            if m:
                name = m.group(1).strip()
                seen[name] = seen.get(name, 0) + 1
                cur = {'key': (name, seen[name]), 'type': m.group(2), 'op': m.group(3),
                       'ne': m.group(5), 'vals': [], 'sum': None}
                nodes.append(cur)
                continue
            if cur is None:
                continue
            s = line.strip()
            if s.startswith('sum ='):
                try:
                    cur['sum'] = float(s.split('=')[1])
                except ValueError:
                    cur['sum'] = float('nan')
            elif s.startswith('[') or s.startswith(']') or s.startswith('...'):
                body = s.replace('...,', ' ').replace('...', ' ')
                cur['vals'] += [float(x) for x in NUM.findall(body)]
    return nodes


def node_err(a, b):
    va, vb = a['vals'], b['vals']
    if not va or len(va) != len(vb):
        return None
    bad = [i for i, (x, y) in enumerate(zip(va, vb)) if x != x or y != y]
    if bad:
        return float('inf')
    scale = max(max(abs(x) for x in va), max(abs(y) for y in vb), 1e-3)
    return max(abs(x - y) for x, y in zip(va, vb)) / scale


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        return 2
    thr = float(sys.argv[3]) if len(sys.argv) > 3 else 0.03
    ref = parse(sys.argv[1])
    hex_ = {n['key']: n for n in parse(sys.argv[2])}
    print(f"{len(ref)} nodes in {sys.argv[1]}, {len(hex_)} in {sys.argv[2]}")
    if not ref or not hex_:
        print("ERROR: a log contains no nodes, so there is nothing to compare (did a run fail?)")
        return 2
    flagged, compared, missing = [], 0, 0
    worst = []
    for n in ref:
        h = hex_.get(n['key'])
        if h is None:
            missing += 1
            continue
        e = node_err(n, h)
        if e is None:
            continue
        compared += 1
        worst.append((e, n))
        if e > thr:
            flagged.append((e, n))
    print(f"compared {compared} nodes ({missing} not found in the second log); threshold {thr}")
    if not flagged:
        print("No node differs above the threshold.")
        return 0
    print(f"\n{len(flagged)} nodes differ. First ones in graph order (this is where it starts):")
    for e, n in flagged[:25]:
        print(f"  err {e:9.4f}  {n['key'][0]:<28} {n['op']:<12} {n['type']:<4} ne={{{n['ne']}}}")
    print("\nLargest errors:")
    for e, n in sorted(flagged, key=lambda x: -x[0])[:10]:
        print(f"  err {e:9.4f}  {n['key'][0]:<28} {n['op']:<12} ne={{{n['ne']}}}")
    return 1


if __name__ == '__main__':
    sys.exit(main())
