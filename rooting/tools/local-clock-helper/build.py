"""Assemble ARMv7 EABI with LLVM C API, package relocation-free text as static ELF.
No runtime dependencies; no privileged build steps."""
import ctypes as C,struct,pathlib,json
P=pathlib.Path(__file__).parent
L=C.CDLL("libLLVM.so.19.1")
ptr=C.c_void_p
def api(n,restype,args):
 f=getattr(L,n);f.restype=restype;f.argtypes=args;return f
for suffix in ['TargetInfo','Target','TargetMC','AsmParser','AsmPrinter']:
 api('LLVMInitializeARM'+suffix,None,[])()
ctx=api('LLVMContextCreate',ptr,[])()
triple=b'armv7-unknown-linux-gnueabi'
src=('target triple = "'+triple.decode()+'"\n'+''.join('module asm '+json.dumps(line)+'\n' for line in (P/'clock-arm.S').read_text().splitlines())).encode()
buf=api('LLVMCreateMemoryBufferWithMemoryRangeCopy',ptr,[C.c_char_p,C.c_size_t,C.c_char_p])(src,len(src),b'clock')
mod=ptr();err=C.c_char_p()
assert api('LLVMParseIRInContext',C.c_int,[ptr,ptr,C.POINTER(ptr),C.POINTER(C.c_char_p)])(ctx,buf,C.byref(mod),C.byref(err))==0,err.value
target=ptr()
assert api('LLVMGetTargetFromTriple',C.c_int,[C.c_char_p,C.POINTER(ptr),C.POINTER(C.c_char_p)])(triple,C.byref(target),C.byref(err))==0,err.value
tm=api('LLVMCreateTargetMachine',ptr,[ptr,C.c_char_p,C.c_char_p,C.c_char_p,C.c_int,C.c_int,C.c_int])(target,triple,b'generic',b'+v7',2,1,0)
assert tm
out=ptr()
assert api('LLVMTargetMachineEmitToMemoryBuffer',C.c_int,[ptr,ptr,C.c_int,C.POINTER(C.c_char_p),C.POINTER(ptr)])(tm,mod,1,C.byref(err),C.byref(out))==0,err.value
data=C.string_at(api('LLVMGetBufferStart',ptr,[ptr])(out),api('LLVMGetBufferSize',C.c_size_t,[ptr])(out))
(P/'clock-arm.o').write_bytes(data)
# Read ELF32 little-endian sections; reject all relocations before packaging.
assert data[:6]==b'\x7fELF\x01\x01'
h=struct.unpack_from('<16sHHIIIIIHHHHHH',data)
assert h[2]==40
shoff,shentsize,shnum,shstrndx=h[6],h[11],h[12],h[13]
sections=[struct.unpack_from('<IIIIIIIIII',data,shoff+i*shentsize) for i in range(shnum)]
st=sections[shstrndx]; names=data[st[4]:st[4]+st[5]]
def name(s):return names[s[0]:].split(b'\0',1)[0]
assert not any(s[1] in (4,9) and s[5] for s in sections), 'relocations present'
text=next(s for s in sections if name(s)==b'.text')
body=data[text[4]:text[4]+text[5]]
assert 100<len(body)<4096
# One RX LOAD and one non-executable RW GNU_STACK.
base=0x10000;off=0x100;size=off+len(body)
ident=b'\x7fELF\x01\x01\x01'+b'\0'*9
eh=struct.pack('<16sHHIIIIIHHHHHH',ident,2,40,1,base+off,52,0,0x05000000,52,32,2,0,0,0)
ph=struct.pack('<IIIIIIII',1,0,base,base,size,size,5,4096)
stack=struct.pack('<IIIIIIII',0x6474e551,0,0,0,0,0,6,16)
exe=(eh+ph+stack).ljust(off,b'\0')+body
(P/'clock-arm').write_bytes(exe)
print('ARM code bytes',len(body),'ELF bytes',len(exe))
