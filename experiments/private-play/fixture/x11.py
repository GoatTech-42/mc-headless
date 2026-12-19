#!/usr/bin/env python3
import ctypes as C, ctypes.util, os, pathlib, re, struct, sys, time, zlib
assert os.environ.get('DISPLAY')==':93' and pathlib.Path('/data/MCH_LATENCY_FIXTURE').read_text().strip()=='mc-headless-private-play-v1'
x=C.CDLL('libX11.so.6'); t=C.CDLL('/fixture/libXtst.so.6'); P=C.c_void_p; U=C.c_ulong; I=C.c_int
for lib,n,rt,args in [(x,'XOpenDisplay',P,[C.c_char_p]),(x,'XDefaultRootWindow',U,[P]),(x,'XFlush',I,[P]),(x,'XSync',I,[P,I]),(x,'XStringToKeysym',U,[C.c_char_p]),(x,'XKeysymToKeycode',C.c_ubyte,[P,U]),(x,'XGetImage',P,[P,U,I,I,C.c_uint,C.c_uint,U,I]),(x,'XDestroyImage',I,[P]),(x,'XGetPixel',U,[P,I,I]),(x,'XSetInputFocus',I,[P,U,I,U]),(x,'XQueryTree',I,[P,U,C.POINTER(U),C.POINTER(U),C.POINTER(C.POINTER(U)),C.POINTER(C.c_uint)]),(x,'XFree',I,[P]),(t,'XTestFakeKeyEvent',I,[P,C.c_uint,I,U]),(t,'XTestFakeButtonEvent',I,[P,C.c_uint,I,U]),(t,'XTestFakeMotionEvent',I,[P,I,I,I,U]),(t,'XTestFakeRelativeMotionEvent',I,[P,I,I,U])]:
 q=getattr(lib,n);q.argtypes=args;q.restype=rt
D=x.XOpenDisplay(None);assert D
root=x.XDefaultRootWindow(D);assert root

def key(name,action):
 sym=x.XStringToKeysym(name.encode());code=x.XKeysymToKeycode(D,sym);assert code,name
 if action=='tap':
  t.XTestFakeKeyEvent(D,code,1,0);x.XSync(D,0);time.sleep(.03);t.XTestFakeKeyEvent(D,code,0,0)
 else:t.XTestFakeKeyEvent(D,code,int(action=='down'),0)
 x.XSync(D,0)

def type_text(s):
 names={' ':'space','-':'minus','_':'minus',':':'semicolon','/':'slash','.':'period',',':'comma','@':'2','~':'grave','+':'equal','=':'equal','^':'6','[':'bracketleft',']':'bracketright'}
 shifted=set('_:@~+^')
 for ch in s:
  needs=ch in shifted or ch.isupper()
  if needs:key('Shift_L','down')
  key(names.get(ch,ch.lower()),'tap')
  if needs:key('Shift_L','up')

def click(x0,y0):
 t.XTestFakeMotionEvent(D,0,x0,y0,0);x.XSync(D,0);time.sleep(.10)
 t.XTestFakeButtonEvent(D,1,1,0);x.XSync(D,0);time.sleep(.08)
 t.XTestFakeButtonEvent(D,1,0,0);x.XSync(D,0);time.sleep(.15)

def region(xx,yy,ww,hh):
 im=x.XGetImage(D,root,xx,yy,ww,hh,~0,2);assert im
 try:
  return bytes(k for y0 in range(hh) for x0 in range(ww) for rgb in [x.XGetPixel(im,x0,y0)] for k in [(rgb>>16)&255,(rgb>>8)&255,rgb&255])
 finally:x.XDestroyImage(im)

def png(path,ww=640,hh=360):
 data=region(0,0,ww,hh);sig=b'\x89PNG\r\n\x1a\n'; line=ww*3
 def chunk(typ,val):return struct.pack('>I',len(val))+typ+val+struct.pack('>I',zlib.crc32(typ+val))
 z=zlib.compress(b''.join(b'\0'+data[i:i+line] for i in range(0,len(data),line)),3)
 f=pathlib.Path(path);assert f.is_absolute() and (f.parent==pathlib.Path('/data') or pathlib.Path('/data') in f.parents)
 f.write_bytes(sig+chunk(b'IHDR',struct.pack('>IIBBBBB',ww,hh,8,2,0,0,0))+chunk(b'IDAT',z)+chunk(b'IEND',b''))

def focus():
 answer=U();parent=U();kids=C.POINTER(U)();n=C.c_uint();x.XQueryTree(D,root,C.byref(answer),C.byref(parent),C.byref(kids),C.byref(n));assert n.value
 try:x.XSetInputFocus(D,kids[n.value-1],2,0);x.XSync(D,0)
 finally:x.XFree(kids)

if __name__=='__main__':
 mode,*args=sys.argv[1:]
 if mode=='key':key(*args)
 elif mode=='click':click(*map(int,args))
 elif mode=='focus':focus()
 elif mode=='text':type_text(args[0])
 elif mode=='chat':key('t','tap');time.sleep(.30);type_text(args[0]);key('Return','tap');time.sleep(.42)
 elif mode=='rel':t.XTestFakeRelativeMotionEvent(D,*map(int,args),0);x.XSync(D,0)
 elif mode=='png':png(*args)
 else:raise ValueError(mode)
