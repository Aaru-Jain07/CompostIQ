"""Dependency-free QR Code generator (Model 2, byte mode, error-correction level M, versions 1-10) -> SVG.
Used for batch passports and the phone link. Verified in tests by decoding with OpenCV when it is installed."""

# version: (ec codewords per block, [(blocks, data codewords per block), ...]) for level M
_M = {1: (10, [(1, 16)]), 2: (16, [(1, 28)]), 3: (26, [(1, 44)]), 4: (18, [(2, 32)]), 5: (24, [(2, 43)]),
      6: (16, [(4, 27)]), 7: (18, [(4, 31)]), 8: (22, [(2, 38), (2, 39)]), 9: (22, [(3, 36), (2, 37)]), 10: (26, [(4, 43), (1, 44)])}
_ALIGN = {1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50]}

_EXP = [0] * 512
_LOG = [0] * 256
_x = 1
for _i in range(255):
    _EXP[_i] = _x
    _LOG[_x] = _i
    _x <<= 1
    if _x & 0x100:
        _x ^= 0x11D
for _i in range(255, 512):
    _EXP[_i] = _EXP[_i - 255]


def _gmul(a, b):
    return 0 if a == 0 or b == 0 else _EXP[_LOG[a] + _LOG[b]]


def _rs_gen(n):
    g = [1]
    for i in range(n):
        ng = [0] * (len(g) + 1)
        for j, c in enumerate(g):
            ng[j] ^= c
            ng[j + 1] ^= _gmul(c, _EXP[i])
        g = ng
    return g


def _rs_ec(data, n):
    gen = _rs_gen(n)
    res = list(data) + [0] * n
    for i in range(len(data)):
        c = res[i]
        if c:
            for j in range(1, len(gen)):
                res[i + j] ^= _gmul(gen[j], c)
    return res[len(data):]


def _bch(value, poly, bits):
    v = value << (poly.bit_length() - 1)
    while v.bit_length() >= poly.bit_length():
        v ^= poly << (v.bit_length() - poly.bit_length())
    return (value << (poly.bit_length() - 1)) | v


def _codewords(data, ver):
    ec, groups = _M[ver]
    cap = sum(b * d for b, d in groups)
    bits = []

    def put(v, n):
        for i in range(n - 1, -1, -1):
            bits.append((v >> i) & 1)
    put(0b0100, 4)
    put(len(data), 8 if ver < 10 else 16)
    for byte in data:
        put(byte, 8)
    put(0, min(4, cap * 8 - len(bits)))
    while len(bits) % 8:
        bits.append(0)
    cw = [int("".join(map(str, bits[i:i + 8])), 2) for i in range(0, len(bits), 8)]
    pad = [0xEC, 0x11]
    i = 0
    while len(cw) < cap:
        cw.append(pad[i % 2])
        i += 1
    blocks, k = [], 0
    for b, d in groups:
        for _ in range(b):
            blocks.append(cw[k:k + d])
            k += d
    ecs = [_rs_ec(bl, ec) for bl in blocks]
    out = []
    for i in range(max(len(b) for b in blocks)):
        for bl in blocks:
            if i < len(bl):
                out.append(bl[i])
    for i in range(ec):
        for e in ecs:
            out.append(e[i])
    return out


def _matrix(ver):
    n = 17 + 4 * ver
    m = [[None] * n for _ in range(n)]

    def finder(r, c):
        for dr in range(-1, 8):
            for dc in range(-1, 8):
                rr, cc = r + dr, c + dc
                if 0 <= rr < n and 0 <= cc < n:
                    on = 0 <= dr <= 6 and 0 <= dc <= 6 and (dr in (0, 6) or dc in (0, 6) or (2 <= dr <= 4 and 2 <= dc <= 4))
                    m[rr][cc] = 1 if on else 0
    finder(0, 0)
    finder(0, n - 7)
    finder(n - 7, 0)
    for i in range(8, n - 8):
        m[6][i] = m[i][6] = 1 if i % 2 == 0 else 0
    pos = _ALIGN[ver]
    for r in pos:
        for c in pos:
            if (r, c) in ((6, 6), (6, n - 7), (n - 7, 6)):    # those three overlap the finder patterns
                continue
            for dr in range(-2, 3):
                for dc in range(-2, 3):
                    m[r + dr][c + dc] = 1 if max(abs(dr), abs(dc)) in (0, 2) else 0
    m[n - 8][8] = 1                      # dark module
    for i in range(9):                   # reserve format areas
        if m[8][i] is None:
            m[8][i] = 0
        if m[i][8] is None:
            m[i][8] = 0
    for i in range(8):
        if m[8][n - 1 - i] is None:
            m[8][n - 1 - i] = 0
        if m[n - 1 - i][8] is None:
            m[n - 1 - i][8] = 0
    if ver >= 7:
        vi = _bch(ver, 0x1F25, 12)
        for i in range(18):
            bit = (vi >> i) & 1
            m[i // 3][n - 11 + i % 3] = bit
            m[n - 11 + i % 3][i // 3] = bit
    return m


_MASKS = [lambda r, c: (r + c) % 2 == 0, lambda r, c: r % 2 == 0, lambda r, c: c % 3 == 0, lambda r, c: (r + c) % 3 == 0,
          lambda r, c: (r // 2 + c // 3) % 2 == 0, lambda r, c: (r * c) % 2 + (r * c) % 3 == 0,
          lambda r, c: ((r * c) % 2 + (r * c) % 3) % 2 == 0, lambda r, c: ((r + c) % 2 + (r * c) % 3) % 2 == 0]


def _place(base, cw, mask):
    n = len(base)
    m = [row[:] for row in base]
    fn = [[base[r][c] is not None for c in range(n)] for r in range(n)]
    bits = [(b >> (7 - i)) & 1 for b in cw for i in range(8)]
    k = 0
    c = n - 1
    up = True
    while c > 0:
        if c == 6:
            c -= 1
        for i in range(n):
            r = n - 1 - i if up else i
            for cc in (c, c - 1):
                if not fn[r][cc]:
                    b = bits[k] if k < len(bits) else 0
                    k += 1
                    if _MASKS[mask](r, cc):
                        b ^= 1
                    m[r][cc] = b
        up = not up
        c -= 2
    fmt = _bch((0b00 << 3) | mask, 0x537, 10) ^ 0x5412      # level M = 00
    for i in range(15):
        bit = (fmt >> i) & 1
        if i < 6:
            m[i][8] = bit
        elif i < 8:
            m[i + 1][8] = bit
        else:
            m[n - 15 + i][8] = bit
        if i < 8:
            m[8][n - 1 - i] = bit
        elif i < 9:
            m[8][15 - i - 1 + 1] = bit
        else:
            m[8][15 - i - 1] = bit
    m[n - 8][8] = 1
    return m


def _penalty(m):
    n = len(m)
    p = 0
    for rows in (m, list(zip(*m))):
        for row in rows:
            run, prev = 0, None
            for v in row:
                if v == prev:
                    run += 1
                else:
                    if run >= 5:
                        p += 3 + run - 5
                    run, prev = 1, v
            if run >= 5:
                p += 3 + run - 5
    for r in range(n - 1):
        for c in range(n - 1):
            if m[r][c] == m[r][c + 1] == m[r + 1][c] == m[r + 1][c + 1]:
                p += 3
    pat = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0]
    for rows in (m, [list(x) for x in zip(*m)]):
        for row in rows:
            for i in range(n - 10):
                seg = list(row[i:i + 11])
                if seg == pat or seg == pat[::-1]:
                    p += 40
    dark = sum(sum(r) for r in m)
    p += abs(dark * 100 // (n * n) - 50) // 5 * 10
    return p


def encode(text):
    data = text.encode("utf-8")
    cap = {v: sum(b * d for b, d in g) - (2 if v < 10 else 3) for v, (e, g) in _M.items()}
    ver = next((v for v in range(1, 11) if len(data) <= cap[v]), None)
    if ver is None:
        raise ValueError("text too long for QR v10-M")
    cw = _codewords(data, ver)
    base = _matrix(ver)
    best = min((_place(base, cw, k) for k in range(8)), key=_penalty)
    return best


def svg(text, scale=6, border=4, dark="#04140A", light="#FFFFFF"):
    m = encode(text)
    n = len(m)
    size = (n + 2 * border) * scale
    path = []
    for r in range(n):
        for c in range(n):
            if m[r][c]:
                path.append(f"M{(c + border) * scale},{(r + border) * scale}h{scale}v{scale}h-{scale}z")
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}" width="{size}" height="{size}" shape-rendering="crispEdges">'
            f'<rect width="100%" height="100%" fill="{light}"/><path fill="{dark}" d="{"".join(path)}"/></svg>')
