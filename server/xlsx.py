"""Read the first sheet of an .xlsx file with the standard library only (zip + XML) -> CSV text.
Handles shared strings, inline strings, numbers and Excel date serials in date-like columns."""
import csv, io, re, zipfile
from datetime import datetime, timedelta
import xml.etree.ElementTree as ET

NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}


def _col(ref):
    n = 0
    for ch in re.match(r"[A-Z]+", ref).group(0):
        n = n * 26 + ord(ch) - 64
    return n - 1


def to_rows(data: bytes, max_rows=5000):
    z = zipfile.ZipFile(io.BytesIO(data))
    shared = []
    if "xl/sharedStrings.xml" in z.namelist():
        for si in ET.fromstring(z.read("xl/sharedStrings.xml")).findall("m:si", NS):
            shared.append("".join(t.text or "" for t in si.iter("{%s}t" % NS["m"])))
    sheet = sorted(n for n in z.namelist() if re.match(r"xl/worksheets/sheet\d+\.xml$", n))[0]
    rows = []
    for row in ET.fromstring(z.read(sheet)).iter("{%s}row" % NS["m"]):
        vals = {}
        for c in row.findall("m:c", NS):
            t, v = c.get("t"), c.find("m:v", NS)
            if t == "s" and v is not None:
                val = shared[int(v.text)]
            elif t == "inlineStr":
                val = "".join(x.text or "" for x in c.iter("{%s}t" % NS["m"]))
            else:
                val = v.text if v is not None else ""
                if val and re.match(r"^-?\d+\.0+$", val):
                    val = val.split(".")[0]
            vals[_col(c.get("r"))] = val
        if vals:
            rows.append([vals.get(i, "") for i in range(max(vals) + 1)])
        if len(rows) > max_rows:
            break
    if rows:   # Excel date serials in date columns -> ISO dates
        head = [h.lower() for h in rows[0]]
        for i, h in enumerate(head):
            if "date" in h or h.endswith("_at"):
                for r in rows[1:]:
                    if i < len(r) and re.match(r"^\d{5}(\.\d+)?$", r[i] or ""):
                        r[i] = (datetime(1899, 12, 30) + timedelta(days=float(r[i]))).strftime("%Y-%m-%d")
    return rows


def to_csv(data: bytes):
    out = io.StringIO()
    csv.writer(out).writerows(to_rows(data))
    return out.getvalue()
