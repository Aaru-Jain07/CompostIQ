# Low-poly but recognisable Mumbai street vehicles + a pedestrian, written as glTF-binary (y up, front = +Z, metres).
import json, struct, math, sys, os
def box(cx,cy,cz,sx,sy,sz,taper=0.0):
    # box centred at (cx,cy,cz) with size; taper narrows the top face (for cabins/roofs)
    x0,x1,y0,y1,z0,z1=cx-sx/2,cx+sx/2,cy-sy/2,cy+sy/2,cz-sz/2,cz+sz/2
    tx,tz=sx*taper/2,sz*taper/2
    v=[(x0,y0,z0),(x1,y0,z0),(x1,y0,z1),(x0,y0,z1),(x0+tx,y1,z0+tz),(x1-tx,y1,z0+tz),(x1-tx,y1,z1-tz),(x0+tx,y1,z1-tz)]
    faces=[(0,1,2,3),(7,6,5,4),(0,4,5,1),(1,5,6,2),(2,6,7,3),(3,7,4,0)]
    return v,faces
def cyl(cx,cy,cz,r,w,n=12,axis='x'):
    v=[];faces=[]
    for s in (-1,1):
        for i in range(n):
            a=2*math.pi*i/n
            v.append((cx+s*w/2,cy+r*math.cos(a),cz+r*math.sin(a)) if axis=='x' else (cx+r*math.cos(a),cy+s*w/2,cz+r*math.sin(a)))
    for i in range(n):
        j=(i+1)%n; faces.append((i,j,n+j,n+i))
    faces.append(tuple(range(n-1,-1,-1))); faces.append(tuple(range(n,2*n)))
    return v,faces
class Mesh:
    def __init__(s): s.parts={}
    def add(s,mat,geo):
        v,f=geo; P=s.parts.setdefault(mat,[[],[],[]])
        for poly in f:
            pts=[v[i] for i in poly]
            # flat normal (Newell)
            nx=ny=nz=0
            for i in range(len(pts)):
                a,b=pts[i],pts[(i+1)%len(pts)]
                nx+=(a[1]-b[1])*(a[2]+b[2]); ny+=(a[2]-b[2])*(a[0]+b[0]); nz+=(a[0]-b[0])*(a[1]+b[1])
            l=math.sqrt(nx*nx+ny*ny+nz*nz) or 1
            # Newell on our winding gives inward for CW-from-outside; enforce outward by checking vs centroid of whole geo
            c=[sum(p[k] for p in v)/len(v) for k in range(3)]; fc=[sum(p[k] for p in pts)/len(pts) for k in range(3)]
            n=(nx/l,ny/l,nz/l)
            if sum((fc[k]-c[k])*n[k] for k in range(3))<0: n=(-n[0],-n[1],-n[2]); pts=pts[::-1]
            base=len(P[0])
            for p in pts: P[0].append(p); P[1].append(n)
            for i in range(1,len(pts)-1): P[2]+= [base,base+i,base+i+1]
    def glb(s,mats,path):
        bin_=bytearray(); bv=[]; acc=[]; prims=[]; materials=[]
        def push(data,target=None):
            while len(bin_)%4: bin_.append(0)
            off=len(bin_); bin_.extend(data); d={"buffer":0,"byteOffset":off,"byteLength":len(data)}
            if target: d["target"]=target
            bv.append(d); return len(bv)-1
        for mi,(name,(P,N,I)) in enumerate(s.parts.items()):
            col,met,rough,emis=mats[name]
            materials.append({"name":name,"pbrMetallicRoughness":{"baseColorFactor":list(col)+[1],"metallicFactor":met,"roughnessFactor":rough},
                              **({"emissiveFactor":list(emis)} if emis else {})})
            pv=push(b''.join(struct.pack('<3f',*p) for p in P),34962)
            mn=[min(p[k] for p in P) for k in range(3)]; mx=[max(p[k] for p in P) for k in range(3)]
            acc.append({"bufferView":pv,"componentType":5126,"count":len(P),"type":"VEC3","min":mn,"max":mx}); pa=len(acc)-1
            nv=push(b''.join(struct.pack('<3f',*n) for n in N),34962)
            acc.append({"bufferView":nv,"componentType":5126,"count":len(N),"type":"VEC3"}); na=len(acc)-1
            iv=push(b''.join(struct.pack('<H',i) for i in I),34963)
            acc.append({"bufferView":iv,"componentType":5123,"count":len(I),"type":"SCALAR"}); ia=len(acc)-1
            prims.append({"attributes":{"POSITION":pa,"NORMAL":na},"indices":ia,"material":mi})
        while len(bin_)%4: bin_.append(0)
        g={"asset":{"version":"2.0","generator":"CompostIQ street kit"},"scene":0,"scenes":[{"nodes":[0]}],"nodes":[{"mesh":0}],
           "meshes":[{"primitives":prims}],"materials":materials,"accessors":acc,"bufferViews":bv,"buffers":[{"byteLength":len(bin_)}]}
        js=json.dumps(g,separators=(',',':')).encode()
        while len(js)%4: js+=b' '
        out=struct.pack('<III',0x46546C67,2,12+8+len(js)+8+len(bin_))+struct.pack('<II',len(js),0x4E4F534A)+js+struct.pack('<II',len(bin_),0x004E4942)+bytes(bin_)
        open(path,'wb').write(out); return len(out)
GLASS=((.08,.11,.14),.4,.15,None); TYRE=((.05,.05,.05),0,.9,None); HUB=((.6,.6,.62),.8,.35,None)
HEAD=((1,1,.92),0,.3,(1,1,.85)); TAIL=((.9,.05,.05),0,.3,(.9,.05,.02)); TRIM=((.12,.12,.13),.2,.6,None)
def wheels(m,xs,zs,r,w,y=None):
    for x in xs:
        for z in zs:
            m.add('tyre',cyl(x,r if y is None else y,z,r,w)); m.add('hub',cyl(x+(w/2+.005)*(1 if x>0 else -1),r if y is None else y,z,r*.55,.02))
def car(body,roof=None,L=4.1,W=1.72,H=1.48,taxi=False):
    m=Mesh(); cl=.28
    m.add('body',box(0,cl+.33,0,W,.66,L))                              # lower body
    m.add('body',box(0,cl+.72,-.05,W*.98,.12,L*.98))                    # shoulder
    m.add('roof' if roof else 'body',box(0,cl+.98,-.15,W*.92,.42,L*.5,taper=.18))   # cabin
    m.add('glass',box(0,cl+.99,-.15,W*.95,.34,L*.47,taper=.2))          # glass band (slightly proud)
    m.add('roof' if roof else 'body',box(0,cl+1.2,-.15,W*.78,.04,L*.38))
    if taxi: m.add('trim',box(0,cl+1.3,-.15,.5,.14,.22))
    m.add('trim',box(0,cl+.2,L/2-.02,W*.96,.16,.06)); m.add('trim',box(0,cl+.2,-L/2+.02,W*.96,.16,.06))   # bumpers
    for s in (-1,1):
        m.add('head',box(s*W*.36,cl+.5,L/2,.28,.12,.03)); m.add('tail',box(s*W*.38,cl+.52,-L/2,.24,.12,.03))
    wheels(m,(-W/2+.1,W/2-.1),(L*.32,-L*.32),.31,.2)
    mats={'body':(body,.35,.4,None),'roof':(roof or body,.3,.45,None),'glass':GLASS,'tyre':TYRE,'hub':HUB,'head':HEAD,'tail':TAIL,'trim':TRIM}
    return m,mats
def bus():
    m=Mesh(); L,W=11.6,2.55; red=(.72,.06,.05)
    m.add('body',box(0,.35+1.45,0,W,2.9,L))
    m.add('glass',box(0,.35+2.05,0,W+.02,.95,L*.88))
    m.add('glass',box(0,.35+1.75,L/2,W*.9,1.5,.03))
    m.add('cream',box(0,.35+1.38,0,W+.03,.18,L+.01))
    m.add('trim',box(0,.35+.18,0,W+.02,.3,L+.02))
    m.add('roofc',box(0,.35+2.95,0,W*.95,.08,L*.96))
    for s in (-1,1): m.add('head',box(s*W*.38,.35+.55,L/2+.01,.3,.16,.03)); m.add('tail',box(s*W*.4,.35+.7,-L/2-.01,.22,.3,.03))
    wheels(m,(-W/2+.15,W/2-.15),(L*.32,-L*.28),.5,.3)
    return m,{'body':(red,.3,.5,None),'cream':((.95,.9,.75),.1,.6,None),'glass':GLASS,'trim':TRIM,'roofc':((.6,.05,.05),.2,.6,None),'tyre':TYRE,'hub':HUB,'head':HEAD,'tail':TAIL}
def auto():
    m=Mesh(); L,W=2.65,1.3; g=(.06,.42,.16); y=(.98,.78,.05)
    m.add('body',box(0,.22+.35,-.15,W,.55,L*.78))
    m.add('body',box(0,.22+.6,L/2-.35,.7,.9,.45,taper=.25))     # nose
    m.add('glass',box(0,.22+1.28,L/2-.42,.95,.5,.06))
    m.add('hood',box(0,.22+1.6,-.1,W*1.04,.12,L*.86))            # yellow canopy
    m.add('hood',box(0,.22+1.15,-L/2+.25,W*1.02,.9,.08))
    for s in (-1,1): m.add('frame',box(s*W*.5,.22+1.15,L/2-.5,.05,.85,.05)); m.add('frame',box(s*W*.5,.22+1.15,-L/2+.3,.05,.85,.05))
    m.add('trim',box(0,.22+.5,-.05,W*.85,.25,.6))                # seat
    m.add('head',box(0,.22+.85,L/2-.12,.18,.14,.03)); 
    for s in (-1,1): m.add('tail',box(s*W*.4,.22+.45,-L/2+.17,.15,.1,.03))
    m.add('tyre',cyl(0,.22,L/2-.3,.22,.12)); wheels(m,(-W/2+.06,W/2-.06),(-L*.3,),.22,.12)
    return m,{'body':(g,.25,.5,None),'hood':(y,.1,.6,None),'frame':TRIM,'trim':TRIM,'glass':GLASS,'tyre':TYRE,'hub':HUB,'head':HEAD,'tail':TAIL}
def person(shirt,pants=(.15,.17,.25),skin=(.55,.36,.24)):
    m=Mesh()
    for s in (-1,1): m.add('pants',box(s*.1,.42,0,.15,.84,.17))
    m.add('shirt',box(0,1.13,0,.44,.62,.25)); 
    for s in (-1,1): m.add('shirt',box(s*.28,1.12,0,.11,.56,.13))
    m.add('skin',box(0,1.58,0,.2,.25,.22)); m.add('hair',box(0,1.72,-.01,.21,.07,.23))
    return m,{'shirt':(shirt,0,.8,None),'pants':(pants,0,.85,None),'skin':(skin,0,.7,None),'hair':((.04,.03,.03),0,.8,None)}
out=sys.argv[1]; os.makedirs(out,exist_ok=True)
kit={'car-white':car((.9,.9,.9)),'car-silver':car((.62,.64,.67)),'car-red':car((.62,.07,.08)),'car-blue':car((.1,.22,.5)),'car-grey':car((.28,.29,.31)),
     'taxi':car((.03,.03,.03),roof=(.98,.78,.05),L=3.85,W=1.6,taxi=True),'bus':bus(),'auto':auto(),
     'person-a':person((.85,.25,.2)),'person-b':person((.95,.95,.92)),'person-c':person((.2,.45,.75),(.3,.25,.2)),'person-d':person((.92,.7,.1),(.1,.1,.12),(.45,.3,.2))}
for k,(m,mats) in kit.items(): print(k,m.glb(mats,os.path.join(out,k+'.glb')))
